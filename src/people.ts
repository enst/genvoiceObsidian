// 对笔记全文做的几种改写。都是 “原文 → 新文”，只动属性区里相关的那几行。
// 纯函数，不依赖 Obsidian。测试见 test/people.test.mjs。

import { hasFrontmatter, readFrontmatterList, renderList, renderScalar, setFrontmatterKey } from './frontmatter';
import { cleanNames, normalizePeople, sameMembers } from './logic';

// 整理 people 和 assignedTo：一行一个名字、小写、去重，被指派的人也在 people 里。
// 只处理两个字段都有的笔记。不需要改、或者字段的写法读不懂时，原样返回。
export function tidyPeopleText(text: string, known: ReadonlySet<string>): string {
	const people = readFrontmatterList(text, 'people');
	const assignedTo = readFrontmatterList(text, 'assignedTo');
	if (!people || !assignedTo || people.items === null || assignedTo.items === null) return text;
	const next = normalizePeople(people.items, assignedTo.items, known);
	let out = text;
	// 哪个字段变了才改哪个字段
	if (!sameMembers(people.items, next.people)) {
		out = setFrontmatterKey(out, 'people', renderList('people', next.people)) ?? out;
	}
	if (!sameMembers(assignedTo.items, next.assignedTo)) {
		out = setFrontmatterKey(out, 'assignedTo', renderList('assignedTo', next.assignedTo)) ?? out;
	}
	return out;
}

export interface AssignResult {
	text: string;
	// 没改成的原因。no-properties：笔记没有属性区；unreadable：字段的写法读不懂；
	// assigned：要从 people 里拿掉的人还被指派着
	problem?: 'no-properties' | 'unreadable' | 'assigned';
}

// 把一个人加进 assignedTo（没有这个字段就加上）；笔记有 people 字段的话，他也要在里面。
export function assignInText(text: string, name: string, known: ReadonlySet<string>): AssignResult {
	if (!hasFrontmatter(text)) return { text, problem: 'no-properties' };
	const people = readFrontmatterList(text, 'people');
	const assignedTo = readFrontmatterList(text, 'assignedTo');
	if ((people && people.items === null) || (assignedTo && assignedTo.items === null)) return { text, problem: 'unreadable' };
	const before = assignedTo?.items ?? [];
	const next = normalizePeople(people?.items ?? [], [...before, name], known);
	let out = text;
	if (!assignedTo || !sameMembers(before, next.assignedTo)) {
		out = setFrontmatterKey(out, 'assignedTo', renderList('assignedTo', next.assignedTo), true) ?? out;
	}
	if (people?.items && !sameMembers(people.items, next.people)) {
		out = setFrontmatterKey(out, 'people', renderList('people', next.people)) ?? out;
	}
	return { text: out };
}

// ------------------------------------------------------------------ 属性面板里选人（点 people / assignedTo 的值）

// 把一个人从 assignedTo 里拿掉。people 不动：不再被指派的人仍然和这篇笔记有关。
export function unassignInText(text: string, name: string, known: ReadonlySet<string>): AssignResult {
	if (!hasFrontmatter(text)) return { text, problem: 'no-properties' };
	const assignedTo = readFrontmatterList(text, 'assignedTo');
	if (!assignedTo) return { text };
	if (assignedTo.items === null) return { text, problem: 'unreadable' };
	const gone = cleanNames([name], known);
	const before = cleanNames(assignedTo.items, known);
	const next = before.filter((person) => !gone.includes(person));
	if (next.length === before.length) return { text }; // 本来就不在里面
	return { text: setFrontmatterKey(text, 'assignedTo', renderList('assignedTo', next)) ?? text };
}

// 把一个人加进 people（没有这个字段就加上）。
export function addPersonInText(text: string, name: string, known: ReadonlySet<string>): AssignResult {
	if (!hasFrontmatter(text)) return { text, problem: 'no-properties' };
	const people = readFrontmatterList(text, 'people');
	const assignedTo = readFrontmatterList(text, 'assignedTo');
	if ((people && people.items === null) || (assignedTo && assignedTo.items === null)) return { text, problem: 'unreadable' };
	const before = people?.items ?? [];
	const next = normalizePeople([...before, name], assignedTo?.items ?? [], known).people;
	if (people && sameMembers(before, next)) return { text };
	return { text: setFrontmatterKey(text, 'people', renderList('people', next), true) ?? text };
}

// 把一个人从 people 里拿掉。他还被指派着就不拿：被指派的人一定在 people 里，拿掉了也会被整理回来，
// 所以要先取消指派。
export function removePersonInText(text: string, name: string, known: ReadonlySet<string>): AssignResult {
	if (!hasFrontmatter(text)) return { text, problem: 'no-properties' };
	const people = readFrontmatterList(text, 'people');
	const assignedTo = readFrontmatterList(text, 'assignedTo');
	if (!people) return { text };
	if (people.items === null || (assignedTo && assignedTo.items === null)) return { text, problem: 'unreadable' };
	const gone = cleanNames([name], known);
	const assigned = cleanNames(assignedTo?.items ?? [], known);
	if (gone.some((person) => assigned.includes(person))) return { text, problem: 'assigned' };
	const before = cleanNames(people.items, known);
	const next = before.filter((person) => !gone.includes(person));
	if (next.length === before.length) return { text };
	return { text: setFrontmatterKey(text, 'people', renderList('people', next)) ?? text };
}

// 把 createdBy 换成一个人。创建人只有一个：原来写着谁（哪怕写了几个）都换掉。people 不动。
export function setCreatedByInText(text: string, name: string, known: ReadonlySet<string>): AssignResult {
	if (!hasFrontmatter(text)) return { text, problem: 'no-properties' };
	const createdBy = readFrontmatterList(text, 'createdBy');
	if (!createdBy) return { text };
	if (createdBy.items === null) return { text, problem: 'unreadable' };
	const wanted = cleanNames([name], known);
	if (wanted.length !== 1) return { text, problem: 'unreadable' }; // 名字整理不成一个人名
	if (createdBy.items.length === 1 && createdBy.items[0] === wanted[0]) return { text }; // 已经是他了
	return { text: setFrontmatterKey(text, 'createdBy', renderScalar('createdBy', wanted[0])) ?? text };
}

// 这篇笔记的 people、assignedTo、createdBy 里现在有谁（整理过的名字）。没有这个字段、或者写法读不懂时是空的。
export function membersInText(text: string, known: ReadonlySet<string>): { people: string[]; assignedTo: string[]; createdBy: string[] } {
	const read = (key: string) => cleanNames(readFrontmatterList(text, key)?.items ?? [], known);
	return { people: read('people'), assignedTo: read('assignedTo'), createdBy: read('createdBy') };
}

export interface PickerEntry {
	name: string; // 显示出来的名字
	key: string; // 比较用的名字（小写）
}

// 选人窗口里的顺序：已经在名单里的排在前面（按名单里的顺序），其余的协作者按字母排。
// 名单里有、但协作者里没有的名字也列出来，这样才能把它拿掉。
export function pickerEntries(collaborators: readonly string[], members: readonly string[]): PickerEntry[] {
	const display = new Map<string, string>();
	for (const name of collaborators) {
		const key = name.trim().toLowerCase();
		if (key !== '' && !display.has(key)) display.set(key, name.trim());
	}
	const out: PickerEntry[] = [];
	const seen = new Set<string>();
	for (const member of members) {
		const key = member.trim().toLowerCase();
		if (key === '' || seen.has(key)) continue;
		seen.add(key);
		out.push({ name: display.get(key) ?? member.trim(), key });
	}
	const rest = [...display.keys()].filter((key) => !seen.has(key)).sort();
	for (const key of rest) out.push({ name: display.get(key) ?? key, key });
	return out;
}

// 改属性区里的 status。没有属性区或者没有 status 字段时返回 null。
export function setStatusInText(text: string, status: string): string | null {
	return setFrontmatterKey(text, 'status', renderScalar('status', status));
}
