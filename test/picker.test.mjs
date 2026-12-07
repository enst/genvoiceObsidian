// 属性面板里点 people / assignedTo 选人：整个插件接在假的 Obsidian 上跑（test/fake-obsidian.mjs）。
// 每个测试描述一次点击或者一次选择，然后看弹出了什么、笔记改成了什么。
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { GenVoicePlugin, World, moment, network, notices, openModals, requests, shownMenus } from './.build/plugin.mjs';

let world;

async function start(notes = {}, hidden = {}, settings = { username: 'mark' }) {
	notices.length = 0;
	openModals.length = 0;
	shownMenus.length = 0;
	requests.length = 0;
	network.respond = () => ({ status: 200, json: { errcode: 0, errmsg: 'ok' } });
	world = new World({
		'All/status.md': 'open\npending\nWIP\nclosed\narchived\n',
		'All/Collaborators/mark.md': '',
		'All/Collaborators/wang.md': '---\nwecom: wang.wei\n---\n',
		'All/Collaborators/anna.md': '',
		'All/Collaborators/Zhao.md': '', // 文件名带大写
		...notes,
	}, hidden);
	await world.start(GenVoicePlugin, settings);
	return world;
}

afterEach(() => {
	if (world) world.stop();
	world = undefined;
});

const today = () => moment().format('YYYY-MM-DD');
const list = (key, names) => (names.length === 0 ? [`${key}: []`] : [`${key}:`, ...names.map((name) => `  - ${name}`)]);

// 一篇任务笔记
const task = ({ people = ['mark'], assignedTo = ['mark'], extra = [] } = {}) => [
	'---',
	'type: task',
	'status: open',
	...list('people', people),
	...list('assignedTo', assignedTo),
	'createdBy: mark',
	'updatedDate: 2026-03-30',
	'# keep this comment',
	...extra,
	'---',
	'# Task',
	'',
].join('\n');

const picker = () => openModals[openModals.length - 1];
const names = (modal, query = '') => modal.getSuggestions(query).map((entry) => entry.name);
const marks = (modal) => Object.fromEntries(modal.getSuggestions('').map((entry) => [entry.name, modal.markFor(entry)]));
const intercepted = (events) => events.mousedown.defaultPrevented && events.mousedown.stopped && events.click.defaultPrevented && events.click.stopped;
const untouched = (events) => !(events.mousedown.defaultPrevented || events.mousedown.stopped || events.click.defaultPrevented || events.click.stopped);

// 在选人窗口里选一个名字（点它，或者选中后按回车）
async function pick(modal, name) {
	const entry = modal.getSuggestions('').find((e) => e.name === name);
	assert.ok(entry, `${name} is not in the list`);
	modal.selectSuggestion(entry, {});
	await world.settle();
}

function nothingHappened() {
	assert.deepEqual(world.fileWrites, [], 'the plugin must not write any file');
	assert.equal(openModals.length, 0, 'no window may open');
}

describe('点 assignedTo 的值', () => {
	it('弹出选人窗口，这次点击不交给 Obsidian；输入框和值区域的空白处都一样', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'anna'], assignedTo: ['mark'] }) });
		world.open('Web/a.md');
		const value = world.listValue('assignedTo', ['mark']);
		assert.ok(intercepted(await world.click(value.input)));
		assert.equal(openModals.length, 1);
		assert.equal(picker().placeholder, 'Assign this task to… (pick someone again to unassign)');
		assert.deepEqual(picker().instructions, [{ command: '↵', purpose: 'add or remove' }, { command: 'esc', purpose: 'done' }]);
		picker().close();
		assert.ok(intercepted(await world.click(value.blank)));
		assert.equal(openModals.length, 2);
		assert.deepEqual(world.fileWrites, [], 'opening the window changes nothing');
	});

	it('列出协作者名单：已经指派的人排在前面并打勾，其余按字母排；输入几个字母过滤', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'wang'], assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['wang']).input);
		assert.deepEqual(names(picker()), ['wang', 'anna', 'mark', 'Zhao']);
		assert.deepEqual(marks(picker()), { wang: '✓', anna: '', mark: '', Zhao: '' });
		assert.deepEqual(names(picker(), 'AN'), ['wang', 'anna']);
		assert.deepEqual(names(picker(), 'zh'), ['Zhao']);
		assert.deepEqual(names(picker(), 'nobody'), []);
	});

	it('选一个还没指派的人：加进 assignedTo，他也进了 people，日期换成今天，其余原样；窗口不关，勾跟着更新', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input);
		await pick(picker(), 'wang');
		assert.equal(world.text('Web/a.md'), task({ people: ['mark', 'wang'], assignedTo: ['mark', 'wang'] }).replace('2026-03-30', today()));
		assert.equal(picker().isOpen, true, 'the window stays open for the next pick');
		assert.deepEqual(marks(picker()), { mark: '✓', wang: '✓', anna: '', Zhao: '' });
		await pick(picker(), 'Zhao');
		assert.match(world.text('Web/a.md'), /assignedTo:\n {2}- mark\n {2}- wang\n {2}- zhao\n/, 'stored in lower case, like every name');
		assert.equal(openModals.length, 1);
	});

	it('再选一次已经指派的人：从 assignedTo 里拿掉，people 里还留着他', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'wang'], assignedTo: ['mark', 'wang'] }) });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark', 'wang']).input);
		await pick(picker(), 'wang');
		assert.equal(world.text('Web/a.md'), task({ people: ['mark', 'wang'], assignedTo: ['mark'] }).replace('2026-03-30', today()));
		assert.deepEqual(marks(picker()), { mark: '✓', wang: '', anna: '', Zhao: '' });
	});

	it('空的 assignedTo', async () => {
		await start({ 'Web/a.md': task({ assignedTo: [] }).replace('assignedTo: []', 'assignedTo:') });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', []).input);
		assert.deepEqual(names(picker()), ['anna', 'mark', 'wang', 'Zhao']);
		await pick(picker(), 'anna');
		assert.match(world.text('Web/a.md'), /people:\n {2}- mark\n {2}- anna\nassignedTo:\n {2}- anna\n/);
	});

	it('名单里有协作者以外的名字（以前留下的）：也列出来，可以拿掉', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'oldname'], assignedTo: ['oldname'] }) });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['oldname']).input);
		assert.deepEqual(names(picker()), ['oldname', 'anna', 'mark', 'wang', 'Zhao']);
		await pick(picker(), 'oldname');
		assert.match(world.text('Web/a.md'), /assignedTo: \[\]\n/);
	});

	it('以前随手写成一行文字的名单（assignedTo: Mark, Wang）：一样能选，顺手整理成一行一个', async () => {
		await start({ 'Web/a.md': '---\npeople: Mark, Wang\nassignedTo: Mark\n---\nbody\n' });
		world.open('Web/a.md');
		// 这种写法 Obsidian 显示成一个文本框
		assert.ok(intercepted(await world.click(world.propertyValue('assignedTo'))));
		assert.deepEqual(marks(picker()), { mark: '✓', anna: '', wang: '', Zhao: '' });
		await pick(picker(), 'wang');
		assert.equal(world.text('Web/a.md'), '---\npeople:\n  - mark\n  - wang\nassignedTo:\n  - mark\n  - wang\n---\nbody\n');
	});
});

describe('点 people 的值', () => {
	it('弹出同样的窗口；还被指派着的人标明 assigned', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'wang', 'anna'], assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		assert.ok(intercepted(await world.click(world.listValue('people', ['mark', 'wang', 'anna']).input)));
		assert.equal(picker().placeholder, 'Add or remove people for this note…');
		assert.deepEqual(names(picker()), ['mark', 'wang', 'anna', 'Zhao']);
		assert.deepEqual(marks(picker()), { mark: '✓', wang: '✓ assigned', anna: '✓', Zhao: '' });
	});

	it('选一个不在里面的人：加进 people，assignedTo 不动', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.listValue('people', ['mark']).input);
		await pick(picker(), 'anna');
		assert.equal(world.text('Web/a.md'), task({ people: ['mark', 'anna'], assignedTo: ['mark'] }).replace('2026-03-30', today()));
		assert.deepEqual(marks(picker()), { mark: '✓ assigned', anna: '✓', wang: '', Zhao: '' });
	});

	it('选一个在里面、没被指派的人：拿掉', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'anna'], assignedTo: ['mark'] }) });
		world.open('Web/a.md');
		await world.click(world.listValue('people', ['mark', 'anna']).input);
		await pick(picker(), 'anna');
		assert.equal(world.text('Web/a.md'), task({ people: ['mark'], assignedTo: ['mark'] }).replace('2026-03-30', today()));
	});

	it('选一个还被指派着的人：不拿，告诉本人先取消指派', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'wang'], assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		await world.click(world.listValue('people', ['mark', 'wang']).input);
		await pick(picker(), 'wang');
		assert.deepEqual(world.fileWrites, []);
		assert.deepEqual(notices, ['wang is assigned to this task. Unassign them first (click assignedTo).']);
		assert.equal(picker().isOpen, true);
		assert.deepEqual(marks(picker()), { mark: '✓', wang: '✓ assigned', anna: '', Zhao: '' });
	});
});

describe('点 createdBy 的值', () => {
	it('弹出同样的窗口，现在的创建人打勾；这个属性只有一个人，提示也不一样', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'wang'], assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		// createdBy 是文本属性，Obsidian 显示成一个文本框
		assert.ok(intercepted(await world.click(world.propertyValue('createdBy'))));
		assert.equal(picker().placeholder, 'Who created this note?');
		assert.deepEqual(picker().instructions, [{ command: '↵', purpose: 'choose' }, { command: 'esc', purpose: 'cancel' }]);
		assert.deepEqual(names(picker()), ['mark', 'anna', 'wang', 'Zhao']);
		assert.deepEqual(marks(picker()), { mark: '✓', anna: '', wang: '', Zhao: '' });
		assert.deepEqual(world.fileWrites, []);
	});

	it('选一个人：createdBy 换成他，日期换成今天，people 和 assignedTo 不动；窗口关掉', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.propertyValue('createdBy'));
		await pick(picker(), 'Zhao');
		assert.equal(world.text('Web/a.md'), task().replace('createdBy: mark', 'createdBy: zhao').replace('2026-03-30', today()));
		assert.equal(picker().isOpen, false, 'one person only: the window closes after the choice');
		await world.click(world.propertyValue('createdBy'));
		assert.deepEqual(marks(picker()), { Zhao: '✓', anna: '', mark: '', wang: '' }, 'opened again: the new creator is ticked (shown as the collaborator note is named)');
	});

	it('选的就是现在的创建人：不改，窗口关掉', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.propertyValue('createdBy'));
		await pick(picker(), 'mark');
		assert.deepEqual(world.fileWrites, []);
		assert.equal(picker().isOpen, false);
	});

	it('空着的 createdBy', async () => {
		await start({ 'Web/a.md': task().replace('createdBy: mark', 'createdBy:') });
		world.open('Web/a.md');
		await world.click(world.propertyValue('createdBy'));
		assert.deepEqual(marks(picker()), { anna: '', mark: '', wang: '', Zhao: '' });
		await pick(picker(), 'anna');
		assert.match(world.text('Web/a.md'), /\ncreatedBy: anna\n/);
	});

	it('双击名字：第一下选中并关了窗口，第二下落在后面的笔记上，不能又点开别的', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.propertyValue('createdBy'));
		await pick(picker(), 'anna');
		assert.equal(openModals.length, 1);
		assert.ok(intercepted(await world.click(world.listValue('people', ['mark']).input, { detail: 2 })));
		assert.equal(openModals.length, 1, 'no second window');
	});

	it('按住修饰键、只读的笔记、笔记里写的是 CreatedBy：不拦', async () => {
		const hidden = {
			'.synchub/client-config.json': JSON.stringify({ schema: 1, personal_dir: '个人/mark' }),
			'.synchub/permissions.json': JSON.stringify({ schema: 1, default: 'none', entries: [{ path: 'All', level: 'read' }, { path: 'Web', level: 'write' }, { path: 'Locked', level: 'read' }] }),
		};
		await start({ 'Web/a.md': task(), 'Locked/b.md': task(), 'Web/c.md': '---\nCreatedBy: mark\n---\n' }, hidden);
		world.open('Web/a.md');
		for (const key of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) assert.ok(untouched(await world.click(world.propertyValue('createdBy'), { [key]: true })), key);
		world.open('Locked/b.md');
		assert.ok(untouched(await world.click(world.propertyValue('createdBy'))));
		world.open('Web/c.md');
		assert.ok(untouched(await world.click(world.propertyValue('CreatedBy'))));
		nothingHappened();
	});

	it('换创建人不发企微通知', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'wang'], assignedTo: ['wang'] }), 'All/wecom.md': '---\nwecomKey: 11111111-2222-3333-4444-555555555555\n---\n' });
		world.open('Web/a.md');
		await world.click(world.propertyValue('createdBy'));
		await pick(picker(), 'anna');
		await world.tick(15_000);
		assert.deepEqual(requests, []);
	});
});

describe('不归它管的点击原样放行', () => {
	it('点已有的名字、点名字上的 ×：Obsidian 自己处理', async () => {
		await start({ 'Web/a.md': task({ people: ['mark', 'anna'] }) });
		world.open('Web/a.md');
		const value = world.listValue('people', ['mark', 'anna']);
		assert.ok(untouched(await world.click(value.pill(1))));
		assert.ok(untouched(await world.click(value.remove(1))));
		nothingHappened();
	});

	it('按住 Alt、Ctrl、⌘、Shift 再点：照常手动输入；右键也不拦', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		for (const key of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
			assert.ok(untouched(await world.click(world.listValue('assignedTo', ['mark']).input, { [key]: true })), key);
		}
		assert.ok(untouched(await world.click(world.listValue('assignedTo', ['mark']).input, { button: 2 })));
		nothingHappened();
	});

	it('别的属性、点在属性名那一侧、不属于任何笔记的面板', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		assert.ok(untouched(await world.click(world.listValue('tags', []).input)));
		assert.ok(untouched(await world.click(world.propertyValue('type'))));
		assert.ok(untouched(await world.click(world.listValue('people', ['mark']).input.closest('.metadata-property'))));
		assert.ok(untouched(await world.click(world.listValue('people', ['mark'], { pane: null }).input)));
		nothingHappened();
	});

	it('这个属性的值既不是列表也不是文本（比如被设成了数字）', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		assert.ok(untouched(await world.click(world.propertyValue('people', { widget: 'metadata-input-number' }))));
		nothingHappened();
	});

	it('笔记里写的是 People、assignedto（大小写不同）：那是另一个属性，插件写不了它', async () => {
		// Obsidian 把属性名转成小写放在页面上，页面上看不出区别
		await start({ 'Web/a.md': '---\nPeople:\n  - mark\nassignedto:\n  - mark\n---\n' });
		world.open('Web/a.md');
		assert.ok(untouched(await world.click(world.listValue('People', ['mark']).input)));
		assert.ok(untouched(await world.click(world.listValue('assignedto', ['mark']).input)));
		nothingHappened();
	});

	it('没有协作者名单', async () => {
		await start({ 'Web/a.md': task() });
		for (const name of ['mark', 'wang', 'anna', 'Zhao']) await world.app.fileManager.renameFile(world.file(`All/Collaborators/${name}.md`), `Elsewhere/${name}.md`);
		world.open('Web/a.md');
		assert.ok(untouched(await world.click(world.listValue('assignedTo', ['mark']).input)));
		assert.equal(openModals.length, 0);
	});

	it('在 SyncHub 里只读的笔记', async () => {
		const hidden = {
			'.synchub/client-config.json': JSON.stringify({ schema: 1, personal_dir: '个人/mark' }),
			'.synchub/permissions.json': JSON.stringify({ schema: 1, default: 'none', entries: [{ path: 'All', level: 'read' }, { path: 'Web', level: 'read' }] }),
		};
		await start({ 'Web/a.md': task() }, hidden);
		world.open('Web/a.md');
		assert.ok(untouched(await world.click(world.listValue('assignedTo', ['mark']).input)));
		nothingHappened();
	});
});

describe('窗口本身', () => {
	it('双击只弹一个；窗口开着时再点别处也不叠第二个；关掉之后可以再开', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		const value = world.listValue('assignedTo', ['mark']);
		await world.click(value.input, { detail: 1 });
		const second = await world.click(value.input, { detail: 2 });
		assert.ok(intercepted(second), 'the second click of a double click is swallowed too');
		await world.click(world.listValue('people', ['mark']).input);
		assert.equal(openModals.length, 1);
		picker().close();
		await world.click(world.listValue('people', ['mark']).input);
		assert.equal(openModals.length, 2);
		assert.equal(picker().placeholder, 'Add or remove people for this note…');
	});

	it('双击属性的值：第二下落在刚弹出的窗口背景上，不能让它把窗口关掉；之后单击窗口外面照常能关', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input, { detail: 1 });
		const background = world.modalBackground();
		assert.ok(intercepted(await world.click(background, { detail: 2 })), 'the second click of the double click never reaches the window');
		assert.equal(picker().isOpen, true);
		assert.ok(untouched(await world.click(background, { detail: 1 })), 'a single click outside is left to Obsidian, which closes the window');
		picker().close();
		assert.ok(intercepted(await world.click(background, { detail: 2 })), 'the second click of a double click that closed the window goes nowhere either');
		world.now += 1_000;
		assert.ok(untouched(await world.click(background, { detail: 2 })), 'a second later, double clicks are nobody\'s business');
	});

	it('在侧栏的 “文件属性” 里点：改的是当前笔记', async () => {
		await start({ 'Web/a.md': task(), 'Web/b.md': task() });
		world.open('Web/b.md');
		await world.click(world.listValue('assignedTo', ['mark'], { pane: world.sidebarEl }).input);
		await pick(picker(), 'anna');
		assert.match(world.text('Web/b.md'), /assignedTo:\n {2}- mark\n {2}- anna\n/);
		assert.equal(world.text('Web/a.md'), task());
	});

	it('窗口开着时当前笔记换了：改的仍然是点的那一篇', async () => {
		await start({ 'Web/a.md': task(), 'Web/b.md': task() });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input);
		world.open('Web/b.md');
		await pick(picker(), 'anna');
		assert.match(world.text('Web/a.md'), /assignedTo:\n {2}- mark\n {2}- anna\n/);
		assert.equal(world.text('Web/b.md'), task());
	});

	it('窗口开着时别人改了这篇笔记：再选的时候以最新的内容为准，不会用旧内容盖掉', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input);
		await world.remoteWrite('Web/a.md', task({ people: ['mark', 'wang'], assignedTo: ['mark', 'wang'], extra: ['priority: high'] }));
		await pick(picker(), 'anna');
		assert.equal(world.text('Web/a.md'),
			task({ people: ['mark', 'wang', 'anna'], assignedTo: ['mark', 'wang', 'anna'], extra: ['priority: high'] }).replace('2026-03-30', today()));
		assert.deepEqual(marks(picker()), { mark: '✓', wang: '✓', anna: '✓', Zhao: '' });
	});

	it('窗口开着时这篇笔记被删了：再选时窗口关掉，不报错', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input);
		const modal = picker();
		world.entries.delete('Web/a.md');
		await pick(modal, 'anna');
		assert.equal(modal.isOpen, false);
		assert.deepEqual(world.fileWrites, []);
		assert.deepEqual(notices, []);
	});

	it('属性的写法读不懂：不改，告诉本人', async () => {
		await start({ 'Web/a.md': '---\npeople:\n  - mark\nassignedTo:\n  - name: wang\n---\n' });
		world.open('Web/a.md');
		await world.click(world.listValue('people', ['mark']).input);
		await pick(picker(), 'anna');
		assert.deepEqual(world.fileWrites, []);
		assert.deepEqual(notices, ['Could not update people automatically. Please edit the properties by hand.']);
	});
});

describe('和别的功能一起', () => {
	it('在窗口里连着指派两个人：企微只发一条，提醒这两个人里有企微账号的', async () => {
		await start({ 'Web/a.md': task(), 'All/wecom.md': '---\nwecomKey: 11111111-2222-3333-4444-555555555555\n---\n' });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input);
		await pick(picker(), 'wang');
		await pick(picker(), 'anna');
		picker().close();
		await world.tick(15_000);
		assert.deepEqual(requests.map((request) => JSON.parse(request.body).text), [
			{ content: 'mark 把《a》指派给了 wang、anna\nWeb/a.md\n', mentioned_list: ['wang.wei'] },
		]);
	});

	it('指派了又在窗口里取消：企微什么都不发', async () => {
		await start({ 'Web/a.md': task(), 'All/wecom.md': '---\nwecomKey: 11111111-2222-3333-4444-555555555555\n---\n' });
		world.open('Web/a.md');
		await world.click(world.listValue('assignedTo', ['mark']).input);
		await pick(picker(), 'wang');
		await pick(picker(), 'wang');
		await world.tick(15_000);
		assert.deepEqual(requests, []);
		assert.match(world.text('Web/a.md'), /assignedTo:\n {2}- mark\ncreatedBy/);
	});

	it('点 status 仍然是原来的菜单', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.click(world.propertyValue('status'));
		assert.equal(shownMenus.length, 1);
		assert.equal(openModals.length, 0);
	});
});
