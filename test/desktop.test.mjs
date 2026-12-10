// 系统通知里不依赖 Obsidian 的部分（src/desktop.ts）。整个插件接在假的 Obsidian 上的测试见 test/desktop-plugin.test.mjs。
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	BURST_LIMIT, BURST_WINDOW_MS, DesktopAlerts, LIVE_MS, NEW_NOTE_WAIT_MS,
	changeFor, renderAlert, renderMore, renderTest, sameNote, watched,
} from './.build/desktop.mjs';
import { NO_FIELDS } from './.build/notify.mjs';

const fields = ({ assignedTo = [], createdBy = [], status = null } = {}) => ({ assignedTo, createdBy, status });
const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const AGO = 60_000; // 同步过来的文件，修改时间是对方一分钟前保存的

function setup(me = 'mark') {
	let now = T0;
	const shown = [];
	const alerts = new DesktopAlerts({ now: () => now, show: (alert) => shown.push(alert) });
	alerts.setMe(me);
	return {
		alerts,
		shown,
		texts: () => shown.map((alert) => `${alert.title} | ${alert.body}`),
		now: () => now,
		advance: (ms) => { now += ms; },
		// 同步过来的改动：文件的修改时间是对方保存的时间
		remote: (path, before, after, ageMs = AGO) => alerts.indexed(path, before, after, now - ageMs),
		// 同步过来的新笔记
		arrive: (path, after, ageMs = AGO) => {
			alerts.created(path, false);
			alerts.indexed(path, NO_FIELDS, after, now - ageMs);
		},
	};
}

describe('和本人有没有关系', () => {
	it('assignedTo 里新出现了本人', () => {
		assert.deepEqual(changeFor('mark', fields({ assignedTo: ['wang'] }), fields({ assignedTo: ['wang', 'mark'] })), { assigned: true, status: null });
	});

	it('本人本来就在 assignedTo 里，又加了别人：无关', () => {
		assert.equal(changeFor('mark', fields({ assignedTo: ['mark'] }), fields({ assignedTo: ['mark', 'wang'] })), null);
	});

	it('本人被指派的任务、本人创建的任务改了状态', () => {
		assert.deepEqual(changeFor('mark', fields({ assignedTo: ['mark'], status: 'open' }), fields({ assignedTo: ['mark'], status: 'closed' })),
			{ assigned: false, status: { from: 'open', to: 'closed' } });
		assert.deepEqual(changeFor('mark', fields({ assignedTo: ['wang'], createdBy: ['mark'], status: 'open' }), fields({ assignedTo: ['wang'], createdBy: ['mark'], status: 'WIP' })),
			{ assigned: false, status: { from: 'open', to: 'WIP' } });
	});

	it('和本人无关的任务改了状态：无关', () => {
		assert.equal(changeFor('mark', fields({ assignedTo: ['wang'], createdBy: ['anna'], status: 'open' }), fields({ assignedTo: ['wang'], createdBy: ['anna'], status: 'closed' })), null);
	});

	it('第一次填上状态、状态清空、改成 archived：都不算', () => {
		assert.equal(changeFor('mark', fields({ assignedTo: ['mark'] }), fields({ assignedTo: ['mark'], status: 'open' })), null);
		assert.equal(changeFor('mark', fields({ assignedTo: ['mark'], status: 'open' }), fields({ assignedTo: ['mark'] })), null);
		assert.equal(changeFor('mark', fields({ assignedTo: ['mark'], status: 'open' }), fields({ assignedTo: ['mark'], status: 'Archived' })), null);
	});

	it('同时被指派、改了状态', () => {
		assert.deepEqual(changeFor('mark', fields({ assignedTo: ['wang'], status: 'open' }), fields({ assignedTo: ['wang', 'mark'], status: 'WIP' })),
			{ assigned: true, status: { from: 'open', to: 'WIP' } });
	});

	it('本人被移出 assignedTo：无关', () => {
		assert.equal(changeFor('mark', fields({ assignedTo: ['mark', 'wang'] }), fields({ assignedTo: ['wang'] })), null);
	});

	it('不知道本人是谁：都无关', () => {
		assert.equal(changeFor('', fields(), fields({ assignedTo: [''] })), null);
	});
});

describe('通知的样子', () => {
	const path = 'Web/项目A/修复登录超时.md';

	it('标题是笔记的标题；正文是发生了什么，第二行是文件夹', () => {
		assert.deepEqual(renderAlert(path, { assigned: true, status: null }, 'zh'), { title: '修复登录超时', body: '指派给了你\nWeb/项目A' });
		assert.deepEqual(renderAlert(path, { assigned: false, status: { from: 'open', to: 'closed' } }, 'zh'), { title: '修复登录超时', body: '状态从 open 改成了 closed\nWeb/项目A' });
		assert.deepEqual(renderAlert(path, { assigned: true, status: { from: 'open', to: 'WIP' } }, 'zh'), { title: '修复登录超时', body: '指派给了你，状态从 open 改成了 WIP\nWeb/项目A' });
	});

	it('英文', () => {
		assert.equal(renderAlert(path, { assigned: true, status: null }, 'en').body, 'Assigned to you\nWeb/项目A');
		assert.equal(renderAlert(path, { assigned: false, status: { from: 'open', to: 'closed' } }, 'en').body, 'Status changed from open to closed\nWeb/项目A');
		assert.equal(renderAlert(path, { assigned: true, status: { from: 'open', to: 'WIP' } }, 'en').body, 'Assigned to you; status changed from open to WIP\nWeb/项目A');
	});

	it('库的根目录下的笔记没有文件夹那一行；太长的状态截短', () => {
		assert.deepEqual(renderAlert('待办.md', { assigned: true, status: null }, 'zh'), { title: '待办', body: '指派给了你' });
		const long = 'x'.repeat(60);
		assert.equal(renderAlert('a.md', { assigned: false, status: { from: 'open', to: long } }, 'zh').body, `状态从 open 改成了 ${'x'.repeat(40)}…`);
	});

	it('合成的那一条、测试通知', () => {
		assert.deepEqual(renderMore(2, 'zh'), { title: 'GenVoice', body: '另外还有 2 条和你有关的任务变化' });
		assert.equal(renderMore(1, 'en').body, '1 more change to tasks of yours');
		assert.equal(renderMore(4, 'en').body, '4 more changes to tasks of yours');
		assert.equal(renderTest('zh').title, 'GenVoice');
	});
});

describe('哪些笔记、哪些是移动', () => {
	it('归档了的、同步工具的冲突副本：不弹', () => {
		assert.equal(watched('Web/a.md'), true);
		assert.equal(watched('Web/_Archived/2026/12/a_202612100900.md'), false);
		assert.equal(watched('Web/a.sync-conflict-20261210-090000-ABCDEFG.md'), false);
	});

	it('删掉的和新出现的是同一篇：文件名一样，或者指派的人和创建人都一样', () => {
		const a = fields({ assignedTo: ['mark', 'wang'], createdBy: ['anna'], status: 'open' });
		assert.equal(sameNote('Web/a.md', a, 'Servers/a.md', fields()), true, 'moved to another folder');
		assert.equal(sameNote('Web/Untitled.md', a, 'Web/修复登录.md', fields({ assignedTo: ['wang', 'mark'], createdBy: ['anna'], status: 'WIP' })), true, 'renamed');
		assert.equal(sameNote('Web/a.md', a, 'Web/b.md', fields({ assignedTo: ['mark'], createdBy: ['anna'] })), false);
		assert.equal(sameNote('Web/a.md', a, 'Web/b.md', fields({ assignedTo: ['mark', 'wang'], createdBy: ['li'] })), false);
	});
});

describe('什么时候弹', () => {
	const before = fields({ assignedTo: ['wang'], createdBy: ['anna'], status: 'open' });
	const assigned = fields({ assignedTo: ['wang', 'mark'], createdBy: ['anna'], status: 'open' });

	it('别处来的改动：马上弹', () => {
		const t = setup();
		t.remote('Web/a.md', before, assigned);
		assert.deepEqual(t.texts(), ['a | 指派给了你\nWeb']);
	});

	it('这台电脑写下的：不弹，不管是谁写的', () => {
		const t = setup();
		t.alerts.written('Web/a.md', true);
		t.advance(30);
		t.alerts.indexed('Web/a.md', before, assigned, t.now() - 30);
		assert.deepEqual(t.shown, []);
	});

	it('这台电脑写下之后，别处的改动又落在上面：索引到的是别处的，弹', () => {
		const t = setup();
		t.alerts.written('Web/a.md', true);
		t.alerts.written('Web/a.md', false);
		t.remote('Web/a.md', before, assigned);
		assert.equal(t.shown.length, 1);
	});

	it('这台电脑的那次保存只管它自己那一次索引', () => {
		const t = setup();
		t.alerts.written('Web/a.md', true);
		t.alerts.indexed('Web/a.md', before, before, t.now());
		t.remote('Web/a.md', before, assigned);
		assert.equal(t.shown.length, 1);
	});

	it('修改时间在 15 分钟以前的改动：不弹（电脑睡着、Obsidian 关着时攒下的）', () => {
		const t = setup();
		t.remote('Web/a.md', before, assigned, LIVE_MS);
		assert.deepEqual(t.shown, []);
		t.remote('Web/b.md', before, assigned, LIVE_MS - 1000);
		assert.deepEqual(t.texts(), ['b | 指派给了你\nWeb']);
	});

	it('对方电脑的时钟快了（修改时间在将来）：照样弹', () => {
		const t = setup();
		t.remote('Web/a.md', before, assigned, -120_000);
		assert.equal(t.shown.length, 1);
	});

	it('不知道之前是什么样：不弹', () => {
		const t = setup();
		t.remote('Web/a.md', undefined, assigned);
		assert.deepEqual(t.shown, []);
	});

	it('用户名还是 placeholder、或者是空的：不弹', () => {
		for (const name of ['placeholder', ' Placeholder ', '']) {
			const t = setup(name);
			t.remote('Web/a.md', before, assigned);
			assert.deepEqual(t.shown, [], name);
		}
	});

	it('用户名的大小写、前后空格不影响', () => {
		const t = setup(' Mark ');
		t.remote('Web/a.md', before, assigned);
		assert.equal(t.shown.length, 1);
	});

	it('关掉开关：不弹；再打开，只弹之后的', () => {
		const t = setup();
		t.alerts.setEnabled(false);
		t.remote('Web/a.md', before, assigned);
		t.alerts.setEnabled(true);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
		t.remote('Web/b.md', before, assigned);
		assert.equal(t.shown.length, 1);
	});

	it('归档目录里的笔记、冲突副本：不弹', () => {
		const t = setup();
		t.remote('Web/_Archived/2026/12/a_202612100900.md', before, assigned);
		t.arrive('Web/a.sync-conflict-20261210-090000-ABCDEFG.md', assigned);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('英文', () => {
		const t = setup();
		t.alerts.setLanguage('en');
		t.remote('Web/a.md', before, assigned);
		assert.deepEqual(t.texts(), ['a | Assigned to you\nWeb']);
	});
});

describe('新出现的笔记', () => {
	const mine = fields({ assignedTo: ['mark'], createdBy: ['anna'], status: 'open' });

	it('同步来的新任务指派给了本人：等两秒再弹', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.alerts.tick();
		assert.deepEqual(t.shown, [], 'not right away');
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.texts(), ['new | 指派给了你\nWeb']);
		t.advance(60_000);
		t.alerts.tick();
		assert.equal(t.shown.length, 1, 'once');
	});

	it('这台电脑上建的新笔记：不弹', () => {
		const t = setup();
		t.alerts.created('Web/new.md', true);
		t.alerts.indexed('Web/new.md', NO_FIELDS, mine, t.now());
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('别人把任务移到另一个文件夹（先出现新的，再删掉旧的）：不弹', () => {
		const t = setup();
		t.arrive('Servers/a.md', mine);
		t.advance(100);
		t.alerts.removed('Web/a.md', mine);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('别人给任务改名（新名字，同样的人）：不弹', () => {
		const t = setup();
		t.arrive('Web/修复登录.md', mine);
		t.alerts.removed('Web/Untitled.md', mine);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('旧的先删掉、新的后出现：一样认得出', () => {
		const t = setup();
		t.alerts.removed('Web/a.md', mine);
		t.advance(500);
		t.arrive('Servers/a.md', mine);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('移动的同时改了状态：按改了状态弹，马上弹', () => {
		const t = setup();
		t.arrive('Servers/a.md', { ...mine, status: 'WIP' });
		t.alerts.removed('Web/a.md', mine);
		assert.deepEqual(t.texts(), ['a | 状态从 open 改成了 WIP\nServers']);
	});

	it('删掉的是另一篇不相干的笔记：新任务照样弹', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.alerts.removed('Web/old.md', fields({ assignedTo: ['wang'], createdBy: ['li'] }));
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.texts(), ['new | 指派给了你\nWeb']);
	});

	it('一分钟以前删掉的笔记：不再当成同一篇', () => {
		const t = setup();
		t.alerts.removed('Web/a.md', mine);
		t.advance(61_000);
		t.arrive('Servers/a.md', mine);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.equal(t.shown.length, 1);
	});

	it('等着的时候又改了：到时候按最新的内容弹，只弹一条', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.advance(1000);
		t.remote('Web/new.md', mine, { ...mine, status: 'WIP' });
		assert.deepEqual(t.shown, [], 'still waiting');
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.texts(), ['new | 指派给了你\nWeb'], 'a new task: its first status is not a change');
	});

	it('等着的时候又把本人去掉了：不弹', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.remote('Web/new.md', mine, { ...mine, assignedTo: ['wang'] });
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('等着的时候本人在这台电脑上改了它：还是弹（是别人指派的）', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.alerts.written('Web/new.md', true);
		t.alerts.indexed('Web/new.md', mine, { ...mine, status: 'WIP' }, t.now());
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.equal(t.shown.length, 1);
	});

	it('等着的时候本人关掉了系统通知：不弹', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.alerts.setEnabled(false);
		t.alerts.setEnabled(true);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});

	it('等着的时候又被删掉了：不弹', () => {
		const t = setup();
		t.arrive('Web/new.md', mine);
		t.alerts.removed('Web/new.md', mine);
		t.advance(NEW_NOTE_WAIT_MS);
		t.alerts.tick();
		assert.deepEqual(t.shown, []);
	});
});

describe('一下子有很多', () => {
	const before = fields({ assignedTo: [], createdBy: ['anna'], status: 'open' });
	const after = fields({ assignedTo: ['mark'], createdBy: ['anna'], status: 'open' });

	it(`一分钟最多弹 ${BURST_LIMIT} 条，多出来的合成一条`, () => {
		const t = setup();
		for (const name of ['a', 'b', 'c', 'd', 'e']) t.remote(`Web/${name}.md`, before, after);
		assert.deepEqual(t.shown.map((alert) => alert.title), ['a', 'b', 'c']);
		t.advance(BURST_WINDOW_MS - 1000);
		t.alerts.tick();
		assert.equal(t.shown.length, 3, 'still inside the minute');
		t.advance(1000);
		t.alerts.tick();
		assert.deepEqual(t.texts().slice(3), ['GenVoice | 另外还有 2 条和你有关的任务变化']);
		t.advance(5000);
		t.alerts.tick();
		assert.equal(t.shown.length, 4, 'the summary is shown once');
	});

	it('合成的那一条之后，新的改动照常弹', () => {
		const t = setup();
		for (const name of ['a', 'b', 'c', 'd']) t.remote(`Web/${name}.md`, before, after);
		t.advance(BURST_WINDOW_MS);
		t.alerts.tick();
		t.remote('Web/f.md', before, after);
		assert.deepEqual(t.shown.map((alert) => alert.title), ['a', 'b', 'c', 'GenVoice', 'f']);
	});
});

describe('点通知', () => {
	const before = fields({ assignedTo: [], status: 'open' });
	const after = fields({ assignedTo: ['mark'], status: 'open' });

	it('点哪条打开哪篇；点过的再点没有笔记', () => {
		const t = setup();
		t.remote('Web/a.md', before, after);
		t.remote('Web/b.md', before, after);
		assert.equal(t.alerts.clicked(t.shown[1].id), 'Web/b.md');
		assert.equal(t.alerts.clicked(t.shown[0].id), 'Web/a.md');
		assert.equal(t.alerts.clicked(t.shown[0].id), null);
	});

	it('笔记后来改了名、被别人移走了：打开它现在的位置', () => {
		const t = setup();
		t.remote('Web/a.md', before, after);
		t.alerts.renamed('Web/a.md', 'Web/a2.md');
		assert.equal(t.alerts.clicked(t.shown[0].id), 'Web/a2.md');

		t.remote('Web/b.md', before, after);
		t.advance(1000);
		t.arrive('Servers/b.md', after);
		t.alerts.removed('Web/b.md', after);
		assert.equal(t.alerts.clicked(t.shown[1].id), 'Servers/b.md');
	});

	it('测试通知、合成的那一条：只回到 Obsidian', () => {
		const t = setup();
		t.alerts.setEnabled(false);
		t.alerts.test();
		assert.equal(t.shown.length, 1, 'the test shows even when switched off');
		assert.equal(t.alerts.clicked(t.shown[0].id), null);
	});
});
