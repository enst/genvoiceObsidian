// 系统通知：整个插件接在假的 Obsidian 上跑（test/fake-obsidian.mjs）。
// 每个测试描述一件 “同步过来的事” 或者 “本人做的事”，然后看这台电脑弹了什么系统通知、没弹什么。
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { GenVoicePlugin, Menu, World, desktopNotifications, notices, openModals, requests, shownMenus } from './.build/plugin.mjs';

const KEY = '11111111-2222-3333-4444-555555555555';
const QUIET = 15_000;
const WAIT = 5_000; // 插件每 5 秒检查一次：同步来的新笔记在这时弹

let world;

async function start(notes = {}, settings = { username: 'mark' }) {
	notices.length = 0;
	openModals.length = 0;
	shownMenus.length = 0;
	requests.length = 0;
	desktopNotifications.length = 0;
	world = new World({
		'All/status.md': 'open\npending\nWIP\nclosed\narchived\n',
		'All/Collaborators/mark.md': '---\nwecom: mark01\n---\n',
		'All/Collaborators/wang.md': '---\nwecom: wang.wei\n---\n',
		'All/Collaborators/anna.md': '',
		'All/Templates/Task.md': '---\ntype: task\nstatus: open\npeople: \nassignedTo:\ncreatedBy: \ncreatedDate: {{date}}\nupdatedDate: {{date}}\n---\n# Task\n\n+++\n\n',
		'All/wecom.md': `---\nwecomKey: ${KEY}\n---\n`,
		...notes,
	});
	await world.start(GenVoicePlugin, settings);
	return world;
}

afterEach(() => {
	if (world) world.stop();
	world = undefined;
});

// 一篇任务笔记。第 2 行（从 0 数）是 status
const task = ({ status = 'open', assignedTo = ['wang'], createdBy = 'anna' } = {}) => [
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

const shown = () => desktopNotifications.map((n) => `${n.title} | ${n.body}`);

async function assign(name) {
	const menu = new Menu();
	world.workspaceEvents.emitSync('editor-menu', menu, world.editor, {});
	menu.items[1].click();
	openModals[openModals.length - 1].onChooseSuggestion(name);
	await world.settle();
}

async function setStatus(status) {
	await world.click(world.propertyValue('status'));
	const menu = shownMenus[shownMenus.length - 1];
	menu.items.find((item) => item.title === status).click();
	menu.hide();
	await world.settle();
}

describe('别人的改动同步过来', () => {
	it('别人把一篇任务指派给本人：马上弹一条；企微那边这台电脑什么都不发', async () => {
		await start({ 'Web/登录超时.md': task() });
		await world.remoteWrite('Web/登录超时.md', task({ assignedTo: ['wang', 'mark'] }));
		assert.deepEqual(shown(), ['登录超时 | 指派给了你\nWeb']);
		await world.tick(QUIET);
		await world.tick(60_000);
		assert.equal(desktopNotifications.length, 1, 'once');
		assert.deepEqual(requests, [], 'WeCom is sent by the computer where the change was made');
	});

	it('别人改了本人创建的任务的状态', async () => {
		await start({ 'Web/a.md': task({ createdBy: 'mark' }) });
		await world.remoteWrite('Web/a.md', task({ createdBy: 'mark', status: 'closed' }));
		assert.deepEqual(shown(), ['a | 状态从 open 改成了 closed\nWeb']);
	});

	it('别人改了指派给本人的任务的状态', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['mark', 'wang'] }) });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['mark', 'wang'], status: 'WIP' }));
		assert.deepEqual(shown(), ['a | 状态从 open 改成了 WIP\nWeb']);
	});

	it('和本人无关的改动：不弹', async () => {
		await start({ 'Web/a.md': task() });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'anna'], status: 'closed' }));
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('名字的写法不一样（Mark、逗号隔开）也认得出本人', async () => {
		await start({ 'Web/a.md': task() });
		await world.remoteWrite('Web/a.md', task().replace('assignedTo:\n  - wang', 'assignedTo: Wang, Mark'));
		assert.deepEqual(shown(), ['a | 指派给了你\nWeb']);
	});

	it('本人正在这篇笔记里打字时，别人的指派到了：弹；本人随后的保存不再弹', async () => {
		await start({ 'Web/a.md': task() });
		const editor = world.open('Web/a.md');
		editor.cursor = editor.getValue().length;
		await world.type('x');
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		editor.cursor = editor.getValue().length;
		await world.type('y');
		await world.save();
		await world.tick(QUIET);
		assert.deepEqual(shown(), ['a | 指派给了你\nWeb']);
	});

	it('同步来的新任务指派给了本人：下一次检查时弹', async () => {
		await start({});
		await world.remoteWrite('Web/new.md', task({ assignedTo: ['mark'] }));
		assert.deepEqual(desktopNotifications, [], 'it might be a note that was moved: wait a moment');
		await world.tick(WAIT);
		assert.deepEqual(shown(), ['new | 指派给了你\nWeb']);
	});

	it('别人给一篇指派给本人的任务改了名、移了文件夹：不弹', async () => {
		await start({});
		await world.remoteWrite('Web/Untitled.md', task({ assignedTo: ['mark'] }));
		await world.tick(WAIT);
		assert.equal(desktopNotifications.length, 1, 'the new task');
		await world.tick(60_000);
		await world.remoteMove('Web/Untitled.md', 'Web/修复登录.md');
		await world.tick(WAIT);
		await world.remoteMove('Web/修复登录.md', 'Servers/修复登录.md');
		await world.tick(WAIT);
		assert.equal(desktopNotifications.length, 1, 'no more');
	});

	it('通知弹出后笔记被别人移走了：点它打开新的位置', async () => {
		await start({ 'Web/a.md': task() });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		await world.remoteMove('Web/a.md', 'Servers/a.md');
		desktopNotifications[0].click();
		await world.settle();
		assert.deepEqual(world.opened, ['Servers/a.md']);
	});

	it('很久以前的改动（Obsidian 关着、电脑睡着时攒下的）：不弹', async () => {
		await start({ 'Web/a.md': task() });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }), 3_600_000);
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('别人归档了一篇本人的任务：不弹', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['mark'] }) });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['mark'], status: 'archived' }));
		await world.remoteMove('Web/a.md', 'Web/_Archived/2026/12/a_202612100900.md');
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
		assert.deepEqual(world.renames, [], 'and this computer does not archive it again');
	});

	it('模板和设置笔记：不弹', async () => {
		await start({});
		await world.remoteWrite('All/Templates/Mine.md', task({ assignedTo: ['mark'] }));
		await world.remoteWrite('All/wecom.md', `---\nwecomKey: ${KEY}\nassignedTo: mark\n---\n`);
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});
});

describe('本人在这台电脑上做的事：不弹', () => {
	it('指派别人、改状态（企微照常发）', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['mark'], createdBy: 'mark' }) });
		world.open('Web/a.md');
		await assign('wang');
		await setStatus('closed');
		await world.tick(QUIET);
		assert.deepEqual(desktopNotifications, []);
		assert.equal(requests.length, 1, 'WeCom as before');
	});

	it('指派给自己', async () => {
		await start({ 'Web/a.md': task() });
		world.open('Web/a.md');
		await assign('mark');
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('在属性区里手写自己的名字', async () => {
		await start({ 'Web/a.md': task({ assignedTo: [] }) });
		const editor = world.open('Web/a.md');
		const line = editor.getValue().split('\n').findIndex((l) => l.startsWith('assignedTo'));
		await world.edit(line, 'assignedTo: Mark');
		await world.save();
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('新建一篇任务、选模板、指派给自己', async () => {
		await start({});
		await world.create('Web/new.md');
		await openModals[openModals.length - 1].onChooseSuggestion(world.file('All/Templates/Task.md'));
		await world.settle();
		assert.match(world.text('Web/new.md'), /^---\ntype: task\n/, 'the template went in');
		await assign('mark');
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});
});

describe('这台电脑上别的程序写的：不弹', () => {
	it('别的程序在库里新建了一篇指派给本人的任务（修改时间是刚刚）', async () => {
		await start({});
		const file = world.put('Web/new.md', task({ assignedTo: ['mark'] }), world.now);
		world.vaultEvents.emitSync('create', file);
		await world.reindex('Web/new.md');
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('别的程序改了一篇任务，把本人加进 assignedTo（修改时间是刚刚）', async () => {
		await start({ 'Web/a.md': task() });
		world.now += 1000;
		const file = world.put('Web/a.md', task({ assignedTo: ['wang', 'mark'] }), world.now);
		await world.vaultEvents.emit('modify', file);
		await world.reindex('Web/a.md');
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});
});

describe('不会来回触发', () => {
	it('同步来的改动弹了通知、本人点了它：库里一个文件都不改，企微一条都不发，所以对方那边什么都不会再收到', async () => {
		await start({ 'Web/a.md': task({ createdBy: 'mark' }), 'Web/b.md': task() });
		world.fileWrites.length = 0;
		await world.remoteWrite('Web/a.md', task({ createdBy: 'mark', assignedTo: ['wang', 'mark'], status: 'WIP' }));
		await world.remoteWrite('Web/b.md', task({ assignedTo: ['wang', 'mark'] }));
		desktopNotifications[0].click();
		await world.settle();
		await world.tick(QUIET);
		await world.tick(60_000);
		assert.equal(desktopNotifications.length, 2);
		assert.deepEqual(world.opened, ['Web/a.md']);
		assert.deepEqual(world.fileWrites, [], 'nothing written: a write would sync back to the other computers');
		assert.deepEqual(world.renames, []);
		assert.deepEqual(requests, [], 'no WeCom message from the computer that received the change');
	});

	it('本人在这台电脑上的改动：企微发一条，这台电脑不弹；改动只写一次', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['mark'], createdBy: 'mark' }) });
		world.fileWrites.length = 0;
		world.open('Web/a.md');
		await assign('wang');
		await world.tick(QUIET);
		await world.tick(60_000);
		assert.deepEqual(world.fileWrites, ['Web/a.md'], 'one write');
		assert.equal(requests.length, 1);
		assert.deepEqual(desktopNotifications, []);
	});
});

describe('点通知', () => {
	it('Obsidian 最小化着：还原窗口、拿到最前面，打开那篇笔记', async () => {
		await start({ 'Web/a.md': task(), 'Web/b.md': task() });
		world.open('Web/b.md');
		world.appWindow.minimized = true;
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		desktopNotifications[0].click();
		await world.settle();
		assert.deepEqual(world.appWindow.calls, ['restore', 'show', 'focus']);
		assert.deepEqual(world.opened, ['Web/a.md']);
		assert.equal(world.app.workspace.getActiveFile().path, 'Web/a.md');
	});

	it('笔记已经被删掉了：提示一下，不报错', async () => {
		await start({ 'Web/a.md': task() });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		await world.remoteRemove('Web/a.md');
		desktopNotifications[0].click();
		await world.settle();
		assert.deepEqual(world.opened, []);
		assert.deepEqual(notices, ['This note is no longer there: Web/a.md']);
	});
});

describe('设置', () => {
	it('这台电脑关掉了系统通知：不弹，企微不受影响', async () => {
		await start({ 'Web/a.md': task() }, { username: 'mark', desktopNotifyEnabled: false });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('在设置里关掉、再打开', async () => {
		await start({ 'Web/a.md': task(), 'Web/b.md': task() });
		world.plugin.settings.desktopNotifyEnabled = false;
		await world.plugin.saveSettings();
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		world.plugin.settings.desktopNotifyEnabled = true;
		await world.plugin.saveSettings();
		await world.remoteWrite('Web/b.md', task({ assignedTo: ['wang', 'mark'] }));
		assert.deepEqual(shown(), ['b | 指派给了你\nWeb']);
	});

	it('关掉企微通知：系统通知照常', async () => {
		await start({ 'Web/a.md': task() }, { username: 'mark', notifyEnabled: false });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		assert.equal(desktopNotifications.length, 1);
	});

	it('库里没有企微的设置笔记：系统通知照常', async () => {
		await start({ 'Web/a.md': task() });
		await world.app.fileManager.renameFile(world.file('All/wecom.md'), 'All/elsewhere.md');
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		assert.equal(desktopNotifications.length, 1);
	});

	it('用户名还是 placeholder：谁的都不弹', async () => {
		await start({ 'Web/a.md': task(), 'Web/b.md': task() }, {});
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'placeholder'] }));
		await world.remoteWrite('Web/b.md', task({ assignedTo: ['wang', 'mark'] }));
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});

	it('在设置里把用户名改成 wang：之后弹的是和 wang 有关的', async () => {
		await start({ 'Web/a.md': task({ assignedTo: ['anna'] }), 'Web/b.md': task({ assignedTo: ['anna'] }) });
		world.plugin.settings.username = 'wang';
		await world.plugin.saveSettings();
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['anna', 'mark'] }));
		await world.remoteWrite('Web/b.md', task({ assignedTo: ['anna', 'wang'] }));
		assert.deepEqual(shown(), ['b | 指派给了你\nWeb']);
	});

	it('设置笔记里 language: en：英文', async () => {
		await start({ 'Web/a.md': task(), 'All/wecom.md': `---\nwecomKey: ${KEY}\nlanguage: en\n---\n` });
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		assert.deepEqual(shown(), ['a | Assigned to you\nWeb']);
	});

	it('测试命令：弹一条测试通知；点它只回到 Obsidian', async () => {
		await start({});
		world.plugin.commands.find((command) => command.id === 'show-desktop-test').callback();
		assert.deepEqual(shown(), ['GenVoice | 这台电脑可以收到系统通知了。点通知会回到 Obsidian。']);
		desktopNotifications[0].click();
		await world.settle();
		assert.deepEqual(world.appWindow.calls, ['show', 'focus']);
		assert.deepEqual(world.opened, []);
	});

	it('没有系统通知可用（手机上）：测试命令说明一下；同步来的改动照常处理，不报错', async () => {
		await start({ 'Web/a.md': task() });
		delete globalThis.window.Notification;
		world.plugin.commands.find((command) => command.id === 'show-desktop-test').callback();
		assert.deepEqual(notices, ['Desktop notifications are not available here']);
		await world.remoteWrite('Web/a.md', task({ assignedTo: ['wang', 'mark'] }));
		await world.tick(WAIT);
		assert.deepEqual(desktopNotifications, []);
	});
});
