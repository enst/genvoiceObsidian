// 企微通知里不依赖 Obsidian 的部分（src/notify.ts）。整个插件接在假的 Obsidian 上的测试见 test/wecom.test.mjs。
// 这里出现的 key 都是编的。
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	MAX_AGE_MS, NO_FIELDS, Notifier, QUIET_MS,
	inScope, parseKey, parseNotifyConfig, parseWecomId, pickFields, renderMessage, titleOf,
} from './.build/notify.mjs';

const KEY = '11111111-2222-3333-4444-555555555555';
const known = new Set(['mark', 'wang', 'anna']);

describe('设置笔记里的 key', () => {
	it('只写 key', () => {
		assert.equal(parseKey(KEY), KEY);
		assert.equal(parseKey(`  ${KEY}  `), KEY);
	});

	it('贴企微给的整条地址也认', () => {
		assert.equal(parseKey(`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`), KEY);
	});

	it('别的地址一律不认：通知不能被转到别的服务器', () => {
		for (const bad of [
			`https://example.com/cgi-bin/webhook/send?key=${KEY}`,
			`http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`,
			`https://qyapi.weixin.qq.com.example.com/cgi-bin/webhook/send?key=${KEY}`,
			`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}&debug=1`,
			`https://qyapi.weixin.qq.com/other?key=${KEY}`,
			`${KEY}@example.com/x`,
			`${KEY}/../x`,
			'short',
			'',
			null,
			undefined,
			12345678901234567890,
			[KEY],
		]) {
			assert.equal(parseKey(bad), null, String(bad));
		}
	});
});

describe('设置笔记', () => {
	it('只写了 key：两种情况都通知，全部文件夹，归档不通知，中文', () => {
		assert.deepEqual(parseNotifyConfig({ wecomKey: KEY }), {
			key: KEY, assigned: true, status: true, folders: [], exclude: [], skipStatus: ['archived'], language: 'zh',
		});
	});

	it('各项都写了', () => {
		assert.deepEqual(parseNotifyConfig({
			wecomKey: KEY, notify: ['Assigned'], folders: ['Web/', '/Servers/Prod'], exclude: 'Web/Private',
			skipStatus: ['Archived', 'closed'], language: 'EN',
		}), {
			key: KEY, assigned: true, status: false, folders: ['Web', 'Servers/Prod'], exclude: ['Web/Private'],
			skipStatus: ['archived', 'closed'], language: 'en',
		});
	});

	it('skipStatus 写成空列表：归档也通知', () => {
		assert.deepEqual(parseNotifyConfig({ wecomKey: KEY, skipStatus: [] }).skipStatus, []);
	});

	it('没有 key、key 不像 key、根本没有属性：不发通知', () => {
		assert.equal(parseNotifyConfig({ notify: ['assigned'] }), null);
		assert.equal(parseNotifyConfig({ wecomKey: 'https://example.com/hook' }), null);
		assert.equal(parseNotifyConfig(undefined), null);
		assert.equal(parseNotifyConfig(null), null);
		assert.equal(parseNotifyConfig([]), null);
	});

	it('范围：folders 是只通知，exclude 是不通知，按整段文件夹名比', () => {
		const config = parseNotifyConfig({ wecomKey: KEY, folders: ['Web'], exclude: ['Web/Private'] });
		assert.equal(inScope('Web/a.md', config), true);
		assert.equal(inScope('Web/sub/a.md', config), true);
		assert.equal(inScope('Web/Private/a.md', config), false);
		assert.equal(inScope('Website/a.md', config), false, 'Website is not inside Web');
		assert.equal(inScope('a.md', config), false);
		assert.equal(inScope('Other/a.md', parseNotifyConfig({ wecomKey: KEY })), true, 'no folders listed: everything');
	});
});

describe('协作者笔记里的企微账号', () => {
	it('企微账号只能是字母、数字和 _ - @ .，以字母或数字开头', () => {
		assert.equal(parseWecomId('WangWei'), 'WangWei');
		assert.equal(parseWecomId(' wang.wei_01@corp '), 'wang.wei_01@corp');
		assert.equal(parseWecomId(10086), '10086');
		for (const bad of ['', '  ', 'wang wei', '<@all>', '王伟', '-wang', 'a>b', null, undefined, ['wang'], 'x'.repeat(65)]) {
			assert.equal(parseWecomId(bad), null, String(bad));
		}
	});
});

describe('笔记里和通知有关的内容', () => {
	it('名字整理成小写、去重；所以插件自己整理人名不算变化', () => {
		const messy = pickFields({ assignedTo: 'Mark, Wang', createdBy: 'Anna', status: ' open ' }, known);
		const tidy = pickFields({ assignedTo: ['mark', 'wang'], createdBy: ['anna'], status: 'open' }, known);
		assert.deepEqual(messy, tidy);
		assert.deepEqual(tidy, { assignedTo: ['mark', 'wang'], createdBy: ['anna'], status: 'open' });
	});

	it('没有属性区、没有这几项：什么都没有', () => {
		assert.equal(pickFields(undefined, known), NO_FIELDS);
		assert.equal(pickFields({ title: 'x', assignedTo: null, status: '' }, known), NO_FIELDS);
		assert.deepEqual(pickFields({ status: 3 }, known), { assignedTo: [], createdBy: [], status: '3' });
		assert.deepEqual(pickFields({ status: ['open'] }, known).status, null, 'a list is not a status');
	});
});

describe('消息正文', () => {
	const wecom = new Map([['wang', 'wang.wei'], ['anna', 'anna01']]);
	const path = 'Web/项目A/修复登录超时.md';
	const message = (parts, language = 'zh') => renderMessage({ actor: 'mark', path, assigned: [], status: null, others: [], ...parts }, wecom, language);

	it('指派：正文里写名字；有企微账号的人放进提醒名单，企微会在消息末尾 @ 他', () => {
		assert.deepEqual(message({ assigned: ['wang', 'li'] }),
			{ content: 'mark 把《修复登录超时》指派给了 wang、li\nWeb/项目A/修复登录超时.md\n', mentions: ['wang.wei'] });
	});

	it('状态变化：提醒被指派的人和创建人', () => {
		assert.deepEqual(message({ status: { from: 'open', to: 'closed' }, others: ['wang', 'anna'] }),
			{ content: 'mark 把《修复登录超时》的状态从 open 改成了 closed\nWeb/项目A/修复登录超时.md\n', mentions: ['wang.wei', 'anna01'] });
	});

	it('状态变化要提醒的人没有企微账号：提醒不到，名字写在正文里', () => {
		assert.deepEqual(message({ status: { from: 'open', to: 'closed' }, others: ['wang', 'anna', 'li'] }),
			{ content: 'mark 把《修复登录超时》的状态从 open 改成了 closed @li\nWeb/项目A/修复登录超时.md\n', mentions: ['wang.wei', 'anna01'] });
		assert.deepEqual(message({ status: { from: 'open', to: 'closed' }, others: ['li'] }),
			{ content: 'mark 把《修复登录超时》的状态从 open 改成了 closed @li\nWeb/项目A/修复登录超时.md', mentions: [] },
			'nobody to mention: no empty line at the end');
	});

	it('两件事合成一条', () => {
		assert.deepEqual(message({ assigned: ['wang'], status: { from: 'open', to: 'WIP' }, others: ['anna'] }),
			{ content: 'mark 把《修复登录超时》指派给了 wang，状态从 open 改成了 WIP\nWeb/项目A/修复登录超时.md\n', mentions: ['wang.wei', 'anna01'] });
	});

	it('英文', () => {
		const en = (parts) => message(parts, 'en').content.split('\n')[0];
		assert.equal(en({ assigned: ['wang', 'li'] }), 'mark assigned "修复登录超时" to wang, li');
		assert.equal(en({ status: { from: 'open', to: 'closed' }, others: ['anna', 'li'] }), 'mark changed the status of "修复登录超时" from open to closed @li');
		assert.equal(en({ assigned: ['wang'], status: { from: 'open', to: 'WIP' } }), 'mark assigned "修复登录超时" to wang and changed its status from open to WIP');
	});

	it('正文里不出现 <@…>：标题、路径、用户名、状态里写着 <@all> 也拆开，不能让它 @ 所有人', () => {
		const sent = renderMessage({
			actor: '<@all>', path: 'Web/<@all> 紧急/<@wang.wei> 看这里.md', assigned: ['wang', '<@all>'],
			status: { from: '<@all>', to: 'closed<@all>' }, others: [],
		}, wecom, 'zh');
		assert.equal(sent.content, '< @all> 把《< @wang.wei> 看这里》指派给了 wang、< @all>，状态从 < @all> 改成了 closed< @all>\nWeb/< @all> 紧急/< @wang.wei> 看这里.md\n');
		assert.equal(sent.content.includes('<@'), false);
		assert.deepEqual(sent.mentions, ['wang.wei'], 'the only person mentioned is the one who was assigned');
	});

	it('标题太长就截断；路径太长就不带路径（企微的上限是 2048 字节）', () => {
		assert.equal(titleOf('a/' + '长'.repeat(200) + '.md'), '长'.repeat(80) + '…');
		assert.equal(titleOf('a/b.txt'), 'b.txt');
		const long = 'Web/' + '很长的文件夹名字/'.repeat(120) + '任务.md';
		const text = renderMessage({ actor: 'mark', path: long, assigned: ['wang'], status: null, others: [] }, wecom, 'zh').content;
		assert.equal(text, 'mark 把《任务》指派给了 wang\n');
		assert.ok(new TextEncoder().encode(text).length <= 2048);
	});
});

// 一个不接 Obsidian 的 Notifier：时间、网络、本机存储都是假的
function bench({ stored = null, config = { wecomKey: KEY }, actor = 'mark' } = {}) {
	const b = { now: 1_000_000, sent: [], warnings: [], stored, respond: () => ({ status: 200, json: { errcode: 0, errmsg: 'ok' } }) };
	b.notifier = new Notifier({
		now: () => b.now,
		post: async (url, body) => {
			const sent = JSON.parse(body);
			b.sent.push({ url, type: sent.msgtype, content: sent.text.content, mentions: sent.text.mentioned_list ?? [] });
			return b.respond();
		},
		load: () => b.stored,
		save: (data) => { b.stored = data; },
		warn: (message) => b.warnings.push(message),
		people: () => ({ names: new Set(['mark', 'wang', 'anna']), wecom: new Map([['wang', 'wang.wei']]) }),
	});
	b.notifier.setActor(actor);
	if (config) b.notifier.setConfig(parseNotifyConfig(config), true);
	// 本人保存了一篇笔记，Obsidian 随后索引了它
	b.localSave = (path, frontmatter) => {
		b.now += 100;
		b.notifier.saved(path, true);
		b.notifier.indexed(path, pickFields(frontmatter, known), known);
	};
	b.remoteSave = (path, frontmatter) => {
		b.now += 100;
		b.notifier.saved(path, false);
		b.notifier.indexed(path, pickFields(frontmatter, known), known);
	};
	b.wait = async (ms) => {
		b.now += ms;
		await b.notifier.tick();
	};
	return b;
}

describe('Notifier', () => {
	const open = { status: 'open', assignedTo: ['mark'], createdBy: ['mark'] };

	it('发往企微的地址是插件自己拼的；发的是 text 消息，要提醒的人在 mentioned_list 里', async () => {
		const b = bench();
		b.notifier.seed('Web/a.md', pickFields(open, known));
		b.localSave('Web/a.md', { ...open, assignedTo: ['mark', 'wang'] });
		await b.wait(QUIET_MS);
		assert.deepEqual(b.sent, [{
			url: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`,
			type: 'text',
			content: 'mark 把《a》指派给了 wang\nWeb/a.md\n',
			mentions: ['wang.wei'],
		}]);
		assert.equal(b.notifier.waiting, 0);
	});

	it('不知道一篇笔记之前是什么样，就不说它改了什么', async () => {
		const b = bench();
		b.localSave('Web/a.md', { ...open, assignedTo: ['mark', 'wang'] }); // 没有 seed 过
		await b.wait(QUIET_MS);
		assert.deepEqual(b.sent, []);
		b.localSave('Web/a.md', { ...open, assignedTo: ['mark', 'wang', 'anna'] }); // 现在知道了
		await b.wait(QUIET_MS);
		assert.equal(b.sent.length, 1);
		assert.equal(b.sent[0].content, 'mark 把《a》指派给了 anna\nWeb/a.md');
		assert.deepEqual(b.sent[0].mentions, [], 'anna has no WeCom account here');
	});

	it('新建的笔记之前什么都没有：第一次保存里指派的人要通知', async () => {
		const b = bench();
		b.notifier.noteCreated('Web/new.md');
		b.localSave('Web/new.md', { status: 'open', assignedTo: ['wang'], createdBy: ['mark'] });
		await b.wait(QUIET_MS);
		assert.equal(b.sent.length, 1);
		assert.equal(b.sent[0].content.split('\n')[0], 'mark 把《new》指派给了 wang', 'a status that was just filled in is not a change');
	});

	it('本机保存之后、索引之前又来了别人的改动：分不清谁改了什么，不发', async () => {
		const b = bench();
		b.notifier.seed('Web/a.md', pickFields(open, known));
		b.notifier.saved('Web/a.md', true);
		b.notifier.saved('Web/a.md', false);
		b.notifier.indexed('Web/a.md', pickFields({ ...open, assignedTo: ['mark', 'wang'] }, known), known);
		await b.wait(QUIET_MS);
		assert.deepEqual(b.sent, []);
	});

	it('本人改完状态，别人又把它改成了别的：不替别人说话', async () => {
		const b = bench();
		b.notifier.seed('Web/a.md', pickFields({ ...open, createdBy: ['anna'] }, known));
		b.localSave('Web/a.md', { ...open, createdBy: ['anna'], status: 'WIP' });
		b.remoteSave('Web/a.md', { ...open, createdBy: ['anna'], status: 'closed' });
		await b.wait(QUIET_MS);
		assert.deepEqual(b.sent, []);
	});

	it('笔记改了名（归档、移动）：按新的路径发', async () => {
		const b = bench();
		b.notifier.seed('Web/a.md', pickFields(open, known));
		b.localSave('Web/a.md', { ...open, assignedTo: ['mark', 'wang'] });
		b.notifier.renamed('Web/a.md', 'Web/sub/b.md');
		await b.wait(QUIET_MS);
		assert.equal(b.sent[0].content, 'mark 把《b》指派给了 wang\nWeb/sub/b.md\n');
	});

	it('笔记删掉了：不发', async () => {
		const b = bench();
		b.notifier.seed('Web/a.md', pickFields(open, known));
		b.localSave('Web/a.md', { ...open, assignedTo: ['mark', 'wang'] });
		b.notifier.removed('Web/a.md');
		await b.wait(QUIET_MS);
		assert.deepEqual(b.sent, []);
		assert.equal(b.notifier.waiting, 0);
	});

	it('存在这台电脑上的内容读不懂、过期了：当作没有，不报错', async () => {
		for (const stored of ['', 'not json', '[]', '{"pending":"x","outbox":7}', '{"pending":[null,{"path":1}],"outbox":[{"content":3},{}]}']) {
			const b = bench({ stored });
			assert.equal(b.notifier.waiting, 0, stored);
			await b.wait(QUIET_MS);
			assert.deepEqual(b.sent, [], stored);
		}
		const old = bench({ stored: JSON.stringify({ v: 1, pending: [], outbox: [{ at: 1_000_000 - MAX_AGE_MS - 1, content: 'old', tries: 0, nextAt: 0 }] }) });
		assert.equal(old.notifier.waiting, 0);
		const fresh = bench({ stored: JSON.stringify({ v: 1, pending: [], outbox: [
			{ at: 1_000_000 - 60_000, content: 'still good', tries: 0, nextAt: 0 }, // 没有提醒名单
			{ at: 1_000_000 - 50_000, content: 'with mentions', mentions: ['wang.wei', '@all', 7, 'a b'], tries: 0, nextAt: 0 },
		] }) });
		await fresh.wait(1);
		await fresh.wait(10_000);
		assert.deepEqual(fresh.sent.map((m) => [m.type, m.content, m.mentions]),
			[['text', 'still good', []], ['text', 'with mentions', ['wang.wei']]],
			'only things that look like accounts are kept');
	});

	it('请求卡住不回来：到时间就当没发出去，后面的照常', async () => {
		const b = bench();
		let hang = true;
		b.notifier = new Notifier({
			now: () => b.now,
			post: (url, body) => {
				b.sent.push(JSON.parse(body).text.content);
				return hang ? new Promise(() => { }) : Promise.resolve({ status: 200, json: { errcode: 0, errmsg: 'ok' } });
			},
			postTimeoutMs: 20,
			load: () => null,
			save: () => { },
			warn: (message) => b.warnings.push(message),
			people: () => ({ names: new Set(['mark', 'wang']), wecom: new Map() }),
		});
		b.notifier.setActor('mark');
		b.notifier.setConfig(parseNotifyConfig({ wecomKey: KEY }), true);
		b.notifier.seed('Web/a.md', pickFields(open, known));
		b.localSave('Web/a.md', { ...open, assignedTo: ['mark', 'wang'] });
		await b.wait(QUIET_MS); // 实际等了 20 毫秒
		assert.equal(b.sent.length, 1);
		assert.equal(b.notifier.waiting, 1, 'still waiting to be delivered');
		hang = false;
		await b.wait(60_000);
		assert.equal(b.sent.length, 2);
		assert.equal(b.notifier.waiting, 0);
		assert.deepEqual(b.warnings, []);
	});

	it('测试消息：马上发，提醒的是发的人自己，并告诉本人结果', async () => {
		const me = bench({ actor: 'Wang' });
		assert.equal(await me.notifier.sendTest(), 'Test notification sent. It should mention you (WeCom account wang.wei); if it does not, that account is not right');
		assert.deepEqual(me.sent[0], { url: `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`, type: 'text', content: 'Wang 发来一条测试消息（GenVoice 插件）\n', mentions: ['wang.wei'] });
		const b = bench();
		assert.equal(await b.notifier.sendTest(), 'Test notification sent. Nobody is mentioned: your collaborator note has no WeCom account (wecom)');
		assert.deepEqual([b.sent[0].content, b.sent[0].mentions], ['mark 发来一条测试消息（GenVoice 插件）', []]);
		b.respond = () => ({ status: 200, json: { errcode: 93000, errmsg: 'invalid webhook url' } });
		assert.equal(await b.notifier.sendTest(), 'WeCom did not accept the message: invalid webhook url (93000)');
		b.respond = () => { throw new Error('offline'); };
		assert.equal(await b.notifier.sendTest(), 'Could not reach WeCom');
		assert.equal(await bench({ config: null }).notifier.sendTest(), 'No settings note found');
		assert.equal(await bench({ config: { wecomKey: 'nope' } }).notifier.sendTest(), 'The key in the settings note is missing or not valid');
	});
});
