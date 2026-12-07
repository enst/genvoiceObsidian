import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	addPersonInText, assignInText, membersInText, pickerEntries, removePersonInText, setCreatedByInText, setStatusInText, tidyPeopleText, unassignInText,
} from './.build/people.mjs';

const known = new Set(['mark', 'wang', 'anna']);

describe('tidyPeopleText：整理 people 和 assignedTo', () => {
	it('1.0.41 会改坏的那篇笔记：现在只有 people、assignedTo 两处变化', () => {
		const before = [
			'---',
			'people: Mark, wang.wei',
			'assignedTo: Mark',
			'createdDate: 2026-03-01',
			'updatedDate: 2026-03-30',
			'dueDate:',
			'# keep this comment',
			'figma: "https://example.com/a?b=1"',
			'---',
			'body',
			'',
		].join('\n');
		const after = [
			'---',
			'people:',
			'  - mark',
			'  - wang',
			'  - wei',
			'assignedTo:',
			'  - mark',
			'createdDate: 2026-03-01',
			'updatedDate: 2026-03-30',
			'dueDate:',
			'# keep this comment',
			'figma: "https://example.com/a?b=1"',
			'---',
			'body',
			'',
		].join('\n');
		assert.equal(tidyPeopleText(before, new Set()), after);
	});

	it('整理过的笔记再整理一遍：原文不变', () => {
		const text = '---\npeople:\n  - mark\n  - wang\nassignedTo:\n  - mark\n---\n';
		assert.equal(tidyPeopleText(text, known), text);
	});

	it('只有一个字段需要改时，另一个字段的写法原样保留', () => {
		assert.equal(
			tidyPeopleText('---\npeople: [mark, anna]\nassignedTo: Wang\n---\n', known),
			'---\npeople:\n  - mark\n  - anna\n  - wang\nassignedTo:\n  - wang\n---\n');
		assert.equal(
			tidyPeopleText('---\npeople: Mark\nassignedTo:\n---\n', known),
			'---\npeople:\n  - mark\nassignedTo:\n---\n', '空的 assignedTo 不会被写成 []');
		assert.equal(tidyPeopleText('---\npeople: mark\nassignedTo: mark\n---\n', known), '---\npeople: mark\nassignedTo: mark\n---\n', '单个值写法、内容已经对的，不改');
	});

	it('缺一个字段、或者没有属性区：不动', () => {
		for (const text of ['---\npeople: Mark\n---\n', '---\nassignedTo: Mark\n---\n', 'people: Mark\nassignedTo: Mark\n', '']) {
			assert.equal(tidyPeopleText(text, known), text);
		}
	});

	it('写法读不懂的笔记：不动', () => {
		const text = '---\npeople:\n  - name: Mark\nassignedTo: Mark\n---\n';
		assert.equal(tidyPeopleText(text, known), text);
	});

	it('去重，被指派的人补进 people', () => {
		assert.equal(
			tidyPeopleText('---\npeople:\n  - mark\n  - mark\nassignedTo:\n  - anna\n---\n', known),
			'---\npeople:\n  - mark\n  - anna\nassignedTo:\n  - anna\n---\n');
	});
});

describe('assignInText：Assign Task To', () => {
	it('加进 assignedTo，也加进 people', () => {
		assert.deepEqual(
			assignInText('---\npeople:\n  - mark\nassignedTo:\nstatus: open\n---\nbody\n', 'wang', known),
			{ text: '---\npeople:\n  - mark\n  - wang\nassignedTo:\n  - wang\nstatus: open\n---\nbody\n' });
	});

	it('已经指派过的人再指派一次：不变', () => {
		const text = '---\npeople:\n  - mark\n  - wang\nassignedTo:\n  - wang\n---\n';
		assert.deepEqual(assignInText(text, 'wang', known), { text });
	});

	it('没有 assignedTo 字段：加上；没有 people 字段：不加 people', () => {
		assert.deepEqual(assignInText('---\ntype: task\n---\n', 'wang', known), { text: '---\ntype: task\nassignedTo:\n  - wang\n---\n' });
	});

	it('顺手把原来的名单整理好', () => {
		assert.deepEqual(
			assignInText('---\npeople: Mark\nassignedTo: Mark\n---\n', 'anna', known),
			{ text: '---\npeople:\n  - mark\n  - anna\nassignedTo:\n  - mark\n  - anna\n---\n' });
	});

	it('没有属性区、写法读不懂：不改，并说明原因', () => {
		assert.deepEqual(assignInText('# Title\n', 'wang', known), { text: '# Title\n', problem: 'no-properties' });
		const odd = '---\npeople:\n  - name: mark\nassignedTo:\n---\n';
		assert.deepEqual(assignInText(odd, 'wang', known), { text: odd, problem: 'unreadable' });
	});
});

describe('setStatusInText：Set Task Status', () => {
	it('只改属性区里的 status', () => {
		assert.equal(
			setStatusInText('---\nstatus:  open\nupdatedDate: 2026-03-30\n---\nstatus: body line\n', 'closed'),
			'---\nstatus: closed\nupdatedDate: 2026-03-30\n---\nstatus: body line\n');
		assert.equal(setStatusInText('---\nstatus:\n---\n', 'in progress'), '---\nstatus: in progress\n---\n');
	});

	it('属性区里没有 status：null（以前会改掉正文里第一行以 status: 开头的内容）', () => {
		assert.equal(setStatusInText('---\ntype: task\n---\nstatus: body line\n', 'closed'), null);
		assert.equal(setStatusInText('status: body line\n', 'closed'), null);
	});
});

// 属性面板里点 people / assignedTo 选人时用到的改写

describe('unassignInText：从 assignedTo 里拿掉一个人', () => {
	const note = '---\ntype: task\npeople:\n  - mark\n  - wang\nassignedTo:\n  - mark\n  - wang\n# keep\ndueDate:\n---\nbody\n';

	it('只动 assignedTo；people 里还留着他', () => {
		assert.deepEqual(unassignInText(note, 'wang', known),
			{ text: '---\ntype: task\npeople:\n  - mark\n  - wang\nassignedTo:\n  - mark\n# keep\ndueDate:\n---\nbody\n' });
		assert.deepEqual(unassignInText(note, 'Wang', known).text, unassignInText(note, 'wang', known).text, 'the name is matched whatever its case');
	});

	it('拿掉最后一个人：写成空列表', () => {
		assert.deepEqual(unassignInText('---\nassignedTo:\n  - wang\n---\n', 'wang', known), { text: '---\nassignedTo: []\n---\n' });
	});

	it('本来就不在里面、没有这个字段：原文不变（不顺手整理别的）', () => {
		const messy = '---\npeople: Mark\nassignedTo: Mark\n---\n';
		assert.deepEqual(unassignInText(messy, 'wang', known), { text: messy });
		assert.deepEqual(unassignInText('---\ntype: task\n---\n', 'wang', known), { text: '---\ntype: task\n---\n' });
	});

	it('随手写的名单也能拿：剩下的整理成一行一个', () => {
		assert.deepEqual(unassignInText('---\nassignedTo: Mark, Wang\n---\n', 'mark', known), { text: '---\nassignedTo:\n  - wang\n---\n' });
	});

	it('没有属性区、写法读不懂：不改，并说明原因', () => {
		assert.deepEqual(unassignInText('# Title\n', 'wang', known), { text: '# Title\n', problem: 'no-properties' });
		const odd = '---\nassignedTo:\n  - name: wang\n---\n';
		assert.deepEqual(unassignInText(odd, 'wang', known), { text: odd, problem: 'unreadable' });
	});
});

describe('addPersonInText：往 people 里加一个人', () => {
	it('只动 people', () => {
		assert.deepEqual(addPersonInText('---\npeople:\n  - mark\nassignedTo:\n  - mark\nstatus: open\n---\nbody\n', 'anna', known),
			{ text: '---\npeople:\n  - mark\n  - anna\nassignedTo:\n  - mark\nstatus: open\n---\nbody\n' });
	});

	it('已经在里面：不变', () => {
		const text = '---\npeople:\n  - mark\n  - anna\n---\n';
		assert.deepEqual(addPersonInText(text, 'Anna', known), { text });
	});

	it('空的 people、没有 people 字段：都能加', () => {
		assert.deepEqual(addPersonInText('---\npeople: \nassignedTo:\n---\n', 'anna', known), { text: '---\npeople:\n  - anna\nassignedTo:\n---\n' });
		assert.deepEqual(addPersonInText('---\ntype: task\n---\n', 'anna', known), { text: '---\ntype: task\npeople:\n  - anna\n---\n' });
	});

	it('随手写的名单：顺手整理好，被指派的人也补进来', () => {
		assert.deepEqual(addPersonInText('---\npeople: Mark\nassignedTo:\n  - wang\n---\n', 'anna', known),
			{ text: '---\npeople:\n  - mark\n  - anna\n  - wang\nassignedTo:\n  - wang\n---\n' });
	});

	it('没有属性区、写法读不懂：不改，并说明原因', () => {
		assert.deepEqual(addPersonInText('# Title\n', 'anna', known), { text: '# Title\n', problem: 'no-properties' });
		const odd = '---\npeople:\n  - name: mark\n---\n';
		assert.deepEqual(addPersonInText(odd, 'anna', known), { text: odd, problem: 'unreadable' });
	});
});

describe('removePersonInText：从 people 里拿掉一个人', () => {
	const note = '---\npeople:\n  - mark\n  - wang\n  - anna\nassignedTo:\n  - wang\n---\nbody\n';

	it('只动 people', () => {
		assert.deepEqual(removePersonInText(note, 'anna', known), { text: '---\npeople:\n  - mark\n  - wang\nassignedTo:\n  - wang\n---\nbody\n' });
	});

	it('他还被指派着：不拿，并说明原因（拿掉了也会被整理回来）', () => {
		assert.deepEqual(removePersonInText(note, 'wang', known), { text: note, problem: 'assigned' });
		assert.deepEqual(removePersonInText('---\npeople: Mark, Wang\nassignedTo: WANG\n---\n', 'wang', known).problem, 'assigned', 'whatever the spelling');
	});

	it('本来就不在里面、没有 people 字段：原文不变', () => {
		assert.deepEqual(removePersonInText(note, 'li', known), { text: note });
		assert.deepEqual(removePersonInText('---\ntype: task\n---\n', 'mark', known), { text: '---\ntype: task\n---\n' });
	});

	it('拿掉最后一个人：写成空列表', () => {
		assert.deepEqual(removePersonInText('---\npeople:\n  - mark\n---\n', 'mark', known), { text: '---\npeople: []\n---\n' });
	});

	it('没有属性区、写法读不懂：不改，并说明原因', () => {
		assert.deepEqual(removePersonInText('# Title\n', 'mark', known), { text: '# Title\n', problem: 'no-properties' });
		const odd = '---\npeople:\n  - mark\nassignedTo:\n  - name: wang\n---\n';
		assert.deepEqual(removePersonInText(odd, 'mark', known), { text: odd, problem: 'unreadable' });
	});
});

describe('setCreatedByInText：把 createdBy 换成一个人', () => {
	const note = '---\ntype: task\npeople:\n  - mark\nassignedTo:\n  - mark\ncreatedBy: mark\n# keep\ndueDate:\n---\nbody\n';

	it('只动 createdBy 那一行；名字存成小写', () => {
		assert.deepEqual(setCreatedByInText(note, 'Anna', known), { text: note.replace('createdBy: mark', 'createdBy: anna') });
	});

	it('已经是他了：不变', () => {
		assert.deepEqual(setCreatedByInText(note, 'mark', known), { text: note });
		assert.deepEqual(setCreatedByInText(note, 'Mark', known), { text: note });
		const asList = '---\ncreatedBy:\n  - mark\n---\n';
		assert.deepEqual(setCreatedByInText(asList, 'mark', known), { text: asList }, 'however it is written, it is left as it is');
	});

	it('空着的 createdBy：填上', () => {
		assert.deepEqual(setCreatedByInText('---\ncreatedBy: \nstatus: open\n---\n', 'wang', known), { text: '---\ncreatedBy: wang\nstatus: open\n---\n' });
		assert.deepEqual(setCreatedByInText('---\ncreatedBy:\n---\n', 'wang', known), { text: '---\ncreatedBy: wang\n---\n' });
	});

	it('写成了列表、写了好几个人：换成一个人', () => {
		assert.deepEqual(setCreatedByInText('---\ncreatedBy:\n  - mark\n  - wang\nstatus: open\n---\n', 'anna', known), { text: '---\ncreatedBy: anna\nstatus: open\n---\n' });
		assert.deepEqual(setCreatedByInText('---\ncreatedBy: [mark]\n---\n', 'anna', known), { text: '---\ncreatedBy: anna\n---\n' });
	});

	it('没有这个字段：原文不变；没有属性区、写法读不懂：不改，并说明原因', () => {
		assert.deepEqual(setCreatedByInText('---\ntype: task\n---\n', 'anna', known), { text: '---\ntype: task\n---\n' });
		assert.deepEqual(setCreatedByInText('# Title\n', 'anna', known), { text: '# Title\n', problem: 'no-properties' });
		const odd = '---\ncreatedBy:\n  - name: mark\n---\n';
		assert.deepEqual(setCreatedByInText(odd, 'anna', known), { text: odd, problem: 'unreadable' });
		assert.deepEqual(setCreatedByInText(note, 'not a name', known), { text: note, problem: 'unreadable' }, 'two words are not one person');
	});
});

describe('选人窗口里列什么', () => {
	it('membersInText：三个属性里现在有谁（整理过的名字）', () => {
		assert.deepEqual(membersInText('---\npeople: Mark, wang\nassignedTo:\n  - Wang\ncreatedBy: Anna\n---\n', known), { people: ['mark', 'wang'], assignedTo: ['wang'], createdBy: ['anna'] });
		assert.deepEqual(membersInText('---\ntype: task\npeople:\n  - name: x\n---\n', known), { people: [], assignedTo: [], createdBy: [] }, 'missing or unreadable: nobody');
		assert.deepEqual(membersInText('no properties\n', known), { people: [], assignedTo: [], createdBy: [] });
	});

	it('pickerEntries：已经在名单里的排前面，其余协作者按字母排；显示协作者笔记的文件名', () => {
		assert.deepEqual(pickerEntries(['Zhao', 'anna', 'mark', 'wang'], ['wang', 'mark']), [
			{ name: 'wang', key: 'wang' },
			{ name: 'mark', key: 'mark' },
			{ name: 'anna', key: 'anna' },
			{ name: 'Zhao', key: 'zhao' },
		]);
	});

	it('pickerEntries：名单里有、协作者里没有的名字也列出来，这样才能拿掉', () => {
		assert.deepEqual(pickerEntries(['anna', 'mark'], ['oldname', 'mark']), [
			{ name: 'oldname', key: 'oldname' },
			{ name: 'mark', key: 'mark' },
			{ name: 'anna', key: 'anna' },
		]);
		assert.deepEqual(pickerEntries(['Anna', 'anna', ' '], ['', 'anna', 'ANNA']), [{ name: 'Anna', key: 'anna' }], 'no duplicates, no blanks');
	});
});
