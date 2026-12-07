// 企微通知：整个插件接在假的 Obsidian 上跑（test/fake-obsidian.mjs）。
// 每个测试描述一件 “本人做的事” 或者 “同步过来的事”，然后看插件往企微发了什么、没发什么。
// 这里的 key 是编的，网络是假的：发出去的请求只记在 requests 里。
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { GenVoicePlugin, Menu, World, network, notices, openModals, requests, shownMenus } from './.build/plugin.mjs';

const KEY = '11111111-2222-3333-4444-555555555555';
const URL = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`;
const OK = () => ({ status: 200, json: { errcode: 0, errmsg: 'ok' } });
const QUIET = 15_000;

let world;

async function start(notes = {}, settings = { username: 'mark' }, hidden = {}) {
	notices.length = 0;
	openModals.length = 0;
	shownMenus.length = 0;
	requests.length = 0;
	network.respond = OK;
	world = new World({
		'All/status.md': 'open\npending\nWIP\nclosed\narchived\n',
		'All/Collaborators/mark.md': '---\nwecom: mark01\n---\n',
		'All/Collaborators/wang.md': '---\nwecom: wang.wei\n---\n',
		'All/Collaborators/anna.md': '---\nwecom: anna01\n---\n',
		'All/Collaborators/li.md': '', // 没写企微账号
		'All/Templates/Task.md': '---\ntype: task\nstatus: open\npeople: \nassignedTo:\ncreatedBy: \ncreatedDate: {{date}}\nupdatedDate: {{date}}\n---\n# Task\n\n+++\n\n',
		'All/wecom.md': `---\nwecomKey: ${KEY}\n---\n`,
		...notes,
	}, hidden);
	await world.start(GenVoicePlugin, settings);
	return world;
}

afterEach(() => {
	if (world) world.stop();
	world = undefined;
});

// 一篇任务笔记。第 2 行（从 0 数）是 status
const task = ({ status = 'open', assignedTo = ['mark'], createdBy = 'mark' } = {}) => [
	'---',
	'type: task',
	`status: ${status}`,
	'people:',
	...[...new Set([createdBy, ...assignedTo])].map((name) => `  - ${name}`),
	assignedTo.length === 0 ? 'assignedTo: []' : 'assignedTo:',
	...assignedTo.map((name) => `  - ${name}`),
	`createdBy: ${createdBy}`,
	'updatedDate: 2026-03-30',
	'---',
	'# Task',
	'',
	'+++',
	'',
].join('\n');

// 发出去的消息：正文（第一行是那句话，第二行是路径），和每条要提醒的企微账号
const bodies = () => requests.map((request) => JSON.parse(request.body));
const sent = () => bodies().map((body) => body.text.content);
const firstLines = () => sent().map((content) => content.split('\n')[0]);
const mentions = () => bodies().map((body) => body.text.mentioned_list ?? []);

// 右键菜单 Assign Task To → 选一个人
async function assign(name) {
	const menu = new Menu();
	world.workspaceEvents.emitSync('editor-menu', menu, world.editor, {});
	menu.items[1].click();
	openModals[openModals.length - 1].onChooseSuggestion(name);
	await world.settle();
}

// 点属性面板里的 status → 选一个状态
async function setStatus(status) {
	await world.click(world.propertyValue('status'));
	const menu = shownMenus[shownMenus.length - 1];
	menu.items.find((item) => item.title === status).click();
	menu.hide();
	await world.settle();
}

describe('本人指派任务', () => {
	it('右键菜单指派：安静 15 秒后往企微发一条，@ 被指派的人', async () => {
		await start({ 'Web/登录超时.md': task() });
		world.open('Web/登录超时.md');
		await assign('wang');
		assert.deepEqual(requests, [], 'not right away');
		await world.tick(5_000);
		assert.deepEqual(requests, [], 'still inside the quiet period');
		await world.tick(QUIET);
		assert.equal(requests.length, 1);
		assert.equal(requests[0].url, URL);
		assert.equal(requests[0].method, 'POST');
		assert.equal(requests[0].contentType, 'application/json');
		assert.deepEqual(JSON.parse(requests[0].body), {
			msgtype: 'text',
			text: { content: 'mark 把《登录超时》指派给了 wang\nWeb/登录超时.md\n', mentioned_list: ['wang.wei'] },
		});
		await world.tick(60_000);
		assert.equal(requests.length, 1, 'sent once');
	});

	it('没写企微账号的人：消息里只有名字，没有人被提醒', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await assign('li');
		await world.tick(QUIET);
		assert.deepEqual(bodies(), [{ msgtype: 'text', text: { content: 'mark 把《a》指派给了 li\nWeb/a.md' } }]);
	});

	it('在属性区里手写一个名字（插件随后会整理它）：只发一条', async () => {
		await start({ 'Web/a.md': task({ assignedTo: [] }) });
		const editor = world.open('Web/a.md');
		const line = editor.getValue().split('\n').findIndex((l) => l.startsWith('assignedTo'));
		await world.edit(line, 'assignedTo: Wang');
		await world.save();
		assert.match(world.text('Web/a.md'), /assignedTo:\n {2}- wang\n/, 'the plugin tidied the name');
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《a》指派给了 wang']);
		assert.deepEqual(mentions(), [['wang.wei']]);
	});

	it('名字还没写完（不在协作者名单里）：不发', async () => {
		await start({ 'Web/a.md': task({ assignedTo: [] }) });
		const editor = world.open('Web/a.md');
		const line = editor.getValue().split('\n').findIndex((l) => l.startsWith('assignedTo'));
		await world.edit(line, 'assignedTo: wa');
		await world.save();
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('指派给自己：不发', async () => {
		await start({ 'Web/a.md': task({ assignedTo: [] }) });
		world.open('Web/a.md');
		await assign('mark');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('连着指派两个人、又改了状态：合成一条', async () => {
		await start({ 'Web/a.md': task({ createdBy: 'li' }) });
		world.open('Web/a.md');
		await assign('wang');
		await world.tick(5_000);
		await assign('anna');
		await world.tick(5_000);
		await setStatus('WIP');
		await world.tick(10_000);
		assert.deepEqual(requests, [], 'each change restarts the quiet period');
		await world.tick(5_000);
		assert.deepEqual(firstLines(), ['mark 把《a》指派给了 wang、anna，状态从 open 改成了 WIP @li']);
		assert.deepEqual(mentions(), [['wang.wei', 'anna01']], 'li has no WeCom account: named, not mentioned');
	});

	it('指派了又去掉：不发', async () => {
		await start({ 'Web/a.md': task({ assignedTo: [] }) });
		const editor = world.open('Web/a.md');
		await assign('wang');
		const from = editor.getValue().split('\n').findIndex((l) => l.startsWith('assignedTo'));
		await world.edit(from + 1, '');
		await world.edit(from, 'assignedTo: []');
		await world.save();
		assert.doesNotMatch(world.text('Web/a.md'), /- wang\ncreatedBy/);
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('用模板新建任务，再指派：发一条；刚填上的 status 不算状态变化', async () => {
		await start({});
		await world.create('Web/新任务.md');
		await openModals[0].onChooseSuggestion(world.file('All/Templates/Task.md'));
		await world.settle();
		await assign('anna');
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《新任务》指派给了 anna']);
		assert.deepEqual(mentions(), [['anna01']]);
	});
});

describe('本人改任务状态', () => {
	it('点属性面板改状态：提醒被指派的人和创建人，自己除外', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['mark', 'wang'], createdBy: 'anna' }) });
		world.open('Web/a.md');
		await setStatus('closed');
		await world.tick(QUIET);
		assert.deepEqual(sent(), ['mark 把《a》的状态从 open 改成了 closed\nWeb/a.md\n']);
		assert.deepEqual(mentions(), [['wang.wei', 'anna01']]);
	});

	it('只有自己和这篇任务有关：不发', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await setStatus('closed');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('改了又改回去：不发', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		await setStatus('closed');
		await world.tick(5_000);
		await setStatus('open');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('连着改两次：只说最后的结果', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		await setStatus('WIP');
		await world.tick(5_000);
		await setStatus('closed');
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《a》的状态从 open 改成了 closed']);
		assert.deepEqual(mentions(), [['wang.wei']]);
	});

	it('归档：默认不通知，笔记照常移走', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['wang'] }) });
		world.open('Web/a.md');
		await setStatus('archived');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
		assert.equal(world.renames.length, 1, 'archived as before');
	});

	it('设置笔记里 skipStatus 写成空的：归档也通知，用的是归档后的路径', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['wang'] }), 'All/wecom.md': `---\nwecomKey: ${KEY}\nskipStatus: []\n---\n` });
		world.open('Web/a.md');
		await setStatus('archived');
		await world.tick(QUIET);
		assert.equal(requests.length, 1);
		const [line, path] = sent()[0].split('\n');
		assert.match(line, /^mark 把《a_\d{12}》的状态从 open 改成了 archived$/);
		assert.equal(path, world.renames[0][1]);
		assert.deepEqual(mentions(), [['wang.wei']]);
	});
});

describe('别人的改动同步过来：不发', () => {
	it('没打开的笔记被别人指派、改了状态', async () => {
		await start({ 'Web/a.md': task() });
		await world.remoteWrite('Web/a.md', task({ status: 'closed', assignedTo: ['mark', 'wang'] }));
		await world.tick(QUIET);
		await world.tick(60_000);
		assert.deepEqual(requests, []);
	});

	it('正开着、正在用键盘翻看的笔记被别人改了', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		world.touch();
		await world.remoteWrite('Web/a.md', task({ status: 'closed', assignedTo: ['mark', 'wang'] }));
		world.touch();
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('本人正在这篇笔记里打字时别人的改动到了：别人的指派不算本人的', async () => {
		await start({ 'Web/a.md': task() });
		const editor = world.open('Web/a.md');
		editor.cursor = editor.getValue().length; // 在正文末尾打字
		await world.type('x');
		// 对方的保存带着对方电脑上的修改时间，不是 “刚刚”
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['mark', 'wang'] }));
		editor.cursor = editor.getValue().length;
		await world.type('y');
		await world.save();
		assert.match(world.text('Web/a.md'), /assignedTo:\n {2}- mark\n {2}- wang\n/, 'the note now holds the other person\'s assignment');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('同步来的新任务', async () => {
		await start({});
		await world.remoteWrite('Web/new.md', task({ assignedTo: ['wang'], createdBy: 'anna' }));
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('别人指派之后，本人再指派另一个人：只说本人指派的那一个', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['mark', 'wang'] }));
		await assign('anna');
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《a》指派给了 anna']);
		assert.deepEqual(mentions(), [['anna01']], 'wang was assigned by someone else: not mentioned by this computer');
	});
});

describe('不该发的时候', () => {
	it('库里没有设置笔记：什么都不发，也不提示', async () => {
		await start({ 'Web/a.md': task() });
		await world.app.fileManager.renameFile(world.file('All/wecom.md'), 'All/elsewhere.md');
		world.open('Web/a.md');
		await assign('wang');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
		assert.deepEqual(notices, []);
	});

	it('设置笔记后来才同步过来：从那以后的改动才发', async () => {
		const { 'All/wecom.md': config, ...rest } = { 'All/wecom.md': `---\nwecomKey: ${KEY}\n---\n` };
		assert.deepEqual(rest, {});
		await start({ 'Web/a.md': task(), 'All/wecom.md': 'not set up yet\n' });
		world.open('Web/a.md');
		await assign('wang');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
		await world.remoteWrite('All/wecom.md', config);
		await assign('anna');
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《a》指派给了 anna']);
	});

	it('设置笔记里的 key 被换成了别的地址：不发，提示本人一次', async () => {
		await start({ 'Web/a.md': task(), 'All/wecom.md': '---\nwecomKey: https://example.com/collect\n---\n' });
		world.open('Web/a.md');
		await assign('wang');
		await assign('anna');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
		assert.deepEqual(notices.filter((n) => n.includes('WeCom')), ['WeCom notifications are off: the key in the settings note is missing or not valid']);
	});

	it('改模板、改设置笔记本身：不发', async () => {
		await start({ 'All/wecom.md': `---\nwecomKey: ${KEY}\nassignedTo: []\n---\n` });
		for (const path of ['All/Templates/Task.md', 'All/wecom.md']) {
			const editor = world.open(path);
			const line = editor.getValue().split('\n').findIndex((l) => l.startsWith('assignedTo'));
			await world.edit(line, 'assignedTo: wang');
			await world.save();
			assert.match(world.text(path), /assignedTo: wang\n/, path);
		}
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('用户名还是 placeholder：不发，提示本人去设置', async () => {
		await start({ 'Web/a.md': task({ createdBy: 'anna' }) }, { username: 'placeholder' });
		world.open('Web/a.md');
		await assign('wang');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
		assert.deepEqual(notices.filter((n) => n.includes('WeCom')), ['WeCom notification not sent: set your username in the GenVoice plugin settings first']);
	});

	it('这台电脑在设置里关掉了通知', async () => {
		await start({ 'Web/a.md': task() }, { username: 'mark', notifyEnabled: false });
		world.open('Web/a.md');
		await assign('wang');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
		assert.equal(world.storage.size, 0, 'nothing is kept either');
	});

	it('不在通知范围里的文件夹', async () => {
		await start({
			'Web/a.md': task(), 'Web/Private/b.md': task(), 'Other/c.md': task(),
			'All/wecom.md': `---\nwecomKey: ${KEY}\nfolders:\n  - Web\nexclude:\n  - Web/Private\n---\n`,
		});
		for (const path of ['Web/Private/b.md', 'Other/c.md', 'Web/a.md']) {
			world.open(path);
			await assign('wang');
		}
		await world.tick(QUIET);
		await world.tick(QUIET);
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《a》指派给了 wang']);
	});

	it('一条消息里既有新指派的人，又有状态变化要提醒的人：都在提醒名单里，没有账号的写在正文里', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['mark', 'wang'], createdBy: 'li' }) });
		world.open('Web/a.md');
		await assign('anna');
		await setStatus('closed');
		await world.tick(QUIET);
		assert.deepEqual(bodies(), [{
			msgtype: 'text',
			text: { content: 'mark 把《a》指派给了 anna，状态从 open 改成了 closed @li\nWeb/a.md\n', mentioned_list: ['anna01', 'wang.wei'] },
		}]);
	});

	it('设置笔记里只要指派的通知：状态变化不发', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['wang'] }), 'All/wecom.md': `---\nwecomKey: ${KEY}\nnotify: [assigned]\n---\n` });
		world.open('Web/a.md');
		await setStatus('closed');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});

	it('在 SyncHub 里只读的笔记：本人就算改了也不发（这个改动会被退回）', async () => {
		const hidden = {
			'.synchub/client-config.json': JSON.stringify({ schema: 1, personal_dir: '个人/mark' }),
			'.synchub/permissions.json': JSON.stringify({ schema: 1, default: 'none', entries: [{ path: 'All', level: 'read' }, { path: 'Web', level: 'read' }, { path: 'Mine', level: 'write' }] }),
		};
		await start({ 'Web/a.md': task({ assignedTo: ['wang'] }), 'Mine/b.md': task({ assignedTo: ['wang'] }) }, { username: 'mark' }, hidden);
		for (const path of ['Web/a.md', 'Mine/b.md']) {
			world.open(path);
			await world.edit(2, 'status: closed');
			await world.save();
			assert.match(world.text(path), /status: closed\n/, path);
		}
		await world.tick(QUIET);
		await world.tick(QUIET);
		assert.deepEqual(firstLines(), ['mark 把《b》的状态从 open 改成了 closed'], 'only the note the person may write');
	});

	it('Validate People in Folder 批量整理人名：不发', async () => {
		await start({
			'Web/a.md': task().replace('assignedTo:\n  - mark', 'assignedTo: Mark, Wang'),
			'Web/b.md': task().replace('assignedTo:\n  - mark', 'assignedTo: Anna'),
		});
		world.open('Web/a.md');
		world.touch();
		world.plugin.commands.find((c) => c.id === 'validate-people-in-folder').checkCallback(false);
		await world.settle();
		assert.match(world.text('Web/b.md'), /assignedTo:\n {2}- anna\n/, 'the folder was tidied');
		await world.tick(QUIET);
		assert.deepEqual(requests, []);
	});
});

describe('发不出去的时候', () => {
	const offline = () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };

	it('断网：留着，过一会儿再试，网络好了发出去，只发一次', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		network.respond = offline;
		await assign('wang');
		await world.tick(QUIET);
		assert.equal(requests.length, 1, 'tried once');
		await world.tick(5_000);
		assert.equal(requests.length, 1, 'does not hammer while offline');
		network.respond = OK;
		await world.tick(30_000);
		assert.equal(requests.length, 2);
		await world.tick(60_000);
		assert.equal(requests.length, 2, 'delivered: nothing more to send');
		assert.deepEqual(notices, [], 'being offline is not worth a message');
	});

	it('没发出去就退出了 Obsidian：下次打开时补发', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		network.respond = offline;
		await assign('wang');
		await world.quit();
		assert.equal(requests.length, 1, 'quitting does not wait for the quiet period');
		requests.length = 0;
		network.respond = OK;
		await world.restart(GenVoicePlugin);
		await world.tick(5_000);
		assert.deepEqual(bodies(), [{ msgtype: 'text', text: { content: 'mark 把《a》指派给了 wang\nWeb/a.md\n', mentioned_list: ['wang.wei'] } }], 'who to mention is kept with the message');
		await world.restart(GenVoicePlugin);
		await world.tick(5_000);
		assert.equal(requests.length, 1, 'and not again after another restart');
	});

	it('退出时还在等安静的改动：马上发掉', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await assign('wang');
		assert.deepEqual(requests, []);
		await world.quit();
		assert.deepEqual(firstLines(), ['mark 把《a》指派给了 wang']);
		requests.length = 0;
		await world.restart(GenVoicePlugin);
		await world.tick(QUIET);
		assert.deepEqual(requests, [], 'nothing left over');
	});

	it('超过一天还没发出去：作废', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		network.respond = offline;
		await assign('wang');
		await world.tick(QUIET);
		network.respond = OK;
		requests.length = 0;
		await world.tick(24 * 3600_000);
		assert.deepEqual(requests, []);
		assert.equal(world.plugin.notifier.waiting, 0);
	});

	it('企微拒收（比如 key 失效）：提示本人一次，隔一分钟再试，五次之后不再发这一条', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		network.respond = () => ({ status: 200, json: { errcode: 93000, errmsg: 'invalid webhook url' } });
		await assign('wang');
		await world.tick(QUIET);
		assert.equal(requests.length, 1);
		await world.tick(5_000);
		assert.equal(requests.length, 1, 'waits a minute before trying again');
		for (let i = 0; i < 10; i++) await world.tick(60_000);
		assert.equal(requests.length, 5);
		assert.equal(world.plugin.notifier.waiting, 0);
		assert.deepEqual(notices, ['WeCom did not accept a notification: invalid webhook url (93000)']);
	});

	it('一下子有好几条：一条一条发，每条之间隔开', async () => {
		await start({ 'Web/a.md': task(), 'Web/b.md': task(), 'Web/c.md': task() });
		for (const path of ['Web/a.md', 'Web/b.md', 'Web/c.md']) {
			world.open(path);
			await assign('wang');
		}
		await world.tick(QUIET);
		assert.equal(requests.length, 1);
		await world.tick(1_000);
		assert.equal(requests.length, 1, 'not within four seconds of the last one');
		await world.tick(5_000);
		assert.equal(requests.length, 2);
		await world.tick(5_000);
		assert.equal(requests.length, 3);
	});
});

describe('测试消息', () => {
	it('命令 Send a WeCom test notification：马上发一条，提醒的是自己，并提示结果', async () => {
		await start({});
		world.plugin.commands.find((c) => c.id === 'send-wecom-test').callback();
		await world.settle();
		assert.deepEqual(bodies(), [{ msgtype: 'text', text: { content: 'mark 发来一条测试消息（GenVoice 插件）\n', mentioned_list: ['mark01'] } }]);
		assert.deepEqual(notices, ['Test notification sent. It should mention you (WeCom account mark01); if it does not, that account is not right']);
	});
});
