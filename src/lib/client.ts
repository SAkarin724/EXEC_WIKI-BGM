export const CORS_ENDPOINT = 'https://exec-wiki-bgm-cors.sakarin724.top';
const BGMAPI_ENDPOINT = 'https://api.bgm.tv';
export const WRITE_GATEWAY_ENDPOINT = 'https://exec-wiki-bgm-write-gateway.hya.moe';

import { type Staff } from './db';
import { durationToSeconds } from './importSource/common';
import { isRelatedSubjectType, relatedSubjectKey, type RelatedSubjectItem, type RelatedSubjectType } from './subjectRelationTypes';
import { resolveSubjectRelation, subjectRelationCode } from './subjectRelationMapping';

export interface SubjectInfo {
    name: string;
    typeID: number;
    infobox: string;
    summary: string;
    metaTags: string[];
}
export interface SubjectEpInfo {
    name: string;
    name_cn: string;
    disc: number;
    ep: number;
    /** 每曲时长；BGM API 可能返回 `hh:mm:ss` 字符串或秒数 */
    duration?: number | string;
    /** BGM API 的秒数列（优先于 duration 字符串） */
    duration_seconds?: number;
}
export interface SubjectRelaPerson {
    id: number;
    name: string;
    relation: string;
    eps: string;
}

const RELEVANT_CAREERS = new Set(['artist', 'illustrator']);

export async function searchPerson(name: string): Promise<Staff[]> {
    const query = name.trim();
    if (query === '') {
        return [];
    }
    return await searchPersonBGMAPI(query).catch(() => []);
}

async function searchPersonBGMAPI(name: string): Promise<Staff[]> {
    const request = new Request(`${BGMAPI_ENDPOINT}/v0/search/persons`, {
        method: 'POST',
        mode: 'cors',
        body: JSON.stringify({ keyword: name }),
    });
    const response = await FETCHERS.BGMAPI.dispatch(request);
    const result = await response.json();
    return result.data.map((r: any) => {
        const aliasBlock = r.infobox.find((block: any) => block.key === '别名')?.value;
        return {
            id: r.id,
            pfp: normalizePfpUrl(r.images.large),
            name: entityUnescape(r.name),
            aliases: aliasBlock ? aliasBlock.map((a: any) => entityUnescape(a.v)) : [],
        };
    });
}

export async function getPerson(pid: number): Promise<[Staff, boolean]> {
    const request = new Request(`${BGMAPI_ENDPOINT}/v0/persons/${pid}`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMAPI.dispatch(request);
    const result = await response.json();
    const aliasBlock = result.infobox.find((block: any) => block.key === '别名')?.value;
    return [
        {
            id: pid,
            pfp: normalizePfpUrl(result.images.large),
            name: entityUnescape(result.name),
            aliases: aliasBlock ? aliasBlock.map((a: any) => entityUnescape(a.v)) : [],
        },
        (result.career ?? []).some((c: string) => RELEVANT_CAREERS.has(c)) // 顺带判断是否是音乐相关人物
    ];
}

export async function getSubjectInfo(sid: number): Promise<SubjectInfo> {
    const request = new Request(`${CORS_ENDPOINT}/p1/wiki/subjects/${sid}`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMPrivateAPI.dispatch(request);
    const result = await response.json();
    return result as SubjectInfo;
}

export async function getPersonInfo(pid: number): Promise<SubjectInfo> {
    const request = new Request(`${CORS_ENDPOINT}/p1/wiki/persons/${pid}`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMPrivateAPI.dispatch(request);
    const result = await response.json();
    return result as SubjectInfo;
}

export async function getSubjectType(sid: number): Promise<number> {
    const request = new Request(`${BGMAPI_ENDPOINT}/v0/subjects/${sid}`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMAPI.dispatch(request);
    const result = await response.json();
    return result.type;
}

export async function getSubjectEpInfo(sid: number): Promise<SubjectEpInfo[]> {
    const request = new Request(`${BGMAPI_ENDPOINT}/v0/episodes?subject_id=${sid}&limit=1000`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMAPI.dispatch(request);
    const result = await response.json();
    (result.data as SubjectEpInfo[]).forEach((ep) => {
        ep.name = entityUnescape(ep.name);
        ep.name_cn = entityUnescape(ep.name_cn);
        if (typeof ep.duration_seconds === 'number' && ep.duration_seconds > 0) {
            ep.duration = ep.duration_seconds;
        } else if (typeof ep.duration === 'string') {
            const text = ep.duration.trim();
            const sec = durationToSeconds(text);
            if (sec !== null) ep.duration = sec;
            else if (/^\d+$/.test(text)) ep.duration = parseInt(text, 10);
        }
    }); // workaround for the HTML entities bug
    return result.data as SubjectEpInfo[];
}

export async function getSubjectRelaPerson(sid: number): Promise<SubjectRelaPerson[]> {
    const request = new Request(`${BGMAPI_ENDPOINT}/v0/subjects/${sid}/persons`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMAPI.dispatch(request);
    const result = await response.json();
    return result as SubjectRelaPerson[];
}

export async function getSubjectRelaPIDList(sid: number): Promise<number[]> {
    const result = await getSubjectRelaPerson(sid);
    return Array.from(new Set(result.map((r) => r.id)));
}

function subjectRequestError(action: string, error: unknown): Error {
    const detail = error instanceof Error ? error.message : String(error);
    return new Error(`${action}失败：${detail}`);
}

async function readSubjectApiJson(response: Response, action: string): Promise<unknown> {
    if (!response.ok) {
        throw new Error(`${action}失败：HTTP ${response.status}`);
    }
    try {
        return await response.json();
    } catch {
        throw new Error(`${action}失败：响应格式异常`);
    }
}

/** 校验公开接口条目并映射为界面模型；字段不合法时返回 null。 */
function toRelatedSubjectItem(raw: any): RelatedSubjectItem | null {
    if (!raw || typeof raw !== 'object') return null;
    if (!isRelatedSubjectType(raw.type) || !Number.isInteger(raw.id) || raw.id <= 0) return null;
    if (typeof raw.name !== 'string') return null;
    const name = entityUnescape(raw.name).trim();
    if (!name) return null;
    const item: RelatedSubjectItem = { id: raw.id, type: raw.type, name };
    if (typeof raw.name_cn === 'string') {
        const nameCn = entityUnescape(raw.name_cn).trim();
        if (nameCn) item.nameCn = nameCn;
    }
    const small = raw.images?.small;
    const grid = raw.images?.grid;
    if (typeof small === 'string' && small.trim()) item.image = small.trim();
    else if (typeof grid === 'string' && grid.trim()) item.image = grid.trim();
    return item;
}

/** 搜索 Bangumi 条目；空关键词或非法类型直接返回 []，失败时抛出可读错误。 */
export async function searchSubjects(keyword: string, type: RelatedSubjectType): Promise<RelatedSubjectItem[]> {
    const query = keyword.trim();
    if (query === '' || !isRelatedSubjectType(type)) return [];
    const action = '搜索条目';
    let response: Response;
    try {
        const request = new Request(`${BGMAPI_ENDPOINT}/v0/search/subjects?limit=20`, {
            method: 'POST',
            mode: 'cors',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keyword: query, filter: { type: [type] } }),
        });
        response = await FETCHERS.BGMAPI.dispatch(request);
    } catch (error) {
        throw subjectRequestError(action, error);
    }
    const payload = await readSubjectApiJson(response, action);
    const data = (payload as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) throw new Error(`${action}失败：响应格式异常`);
    const seen = new Set<string>();
    const items: RelatedSubjectItem[] = [];
    for (const raw of data) {
        const item = toRelatedSubjectItem(raw);
        if (!item) continue;
        const key = relatedSubjectKey(item.type, item.id);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(item);
    }
    return items;
}

/** 读取某一已有条目的关联条目；只保留可展示的类型，并保留公开接口的关系名。 */
export async function getSubjectRelations(subjectId: number): Promise<RelatedSubjectItem[]> {
    const action = '读取关联条目';
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
        throw new Error(`${action}失败：条目 ID 无效`);
    }
    let response: Response;
    try {
        const request = new Request(`${BGMAPI_ENDPOINT}/v0/subjects/${subjectId}/subjects`, {
            method: 'GET',
            mode: 'cors',
        });
        response = await FETCHERS.BGMAPI.dispatch(request);
    } catch (error) {
        throw subjectRequestError(action, error);
    }
    const payload = await readSubjectApiJson(response, action);
    if (!Array.isArray(payload)) throw new Error(`${action}失败：响应格式异常`);
    const seen = new Set<string>();
    const items: RelatedSubjectItem[] = [];
    for (const raw of payload) {
        const item = toRelatedSubjectItem(raw);
        if (!item) continue;
        const key = relatedSubjectKey(item.type, item.id);
        if (seen.has(key)) continue;
        seen.add(key);
        const relation = typeof raw.relation === 'string' ? entityUnescape(raw.relation) : '';
        // 本侧只给得出对方类型名（如「游戏」）时，说明这条关联由对方条目登记，
        // 真实类别要去对方条目的关系列表里找它指向本条目时写的名称。
        let resolved = resolveSubjectRelation(relation);
        if (subjectRelationCode(relation) === null) {
            const reverseRelation = await readReverseRelationName(item.id, subjectId);
            if (reverseRelation) resolved = resolveSubjectRelation(reverseRelation);
        }
        Object.assign(item, resolved);
        items.push(item);
    }
    return items;
}

/**
 * 反查对方条目的关系列表，取它指向 subjectId 这条关系记录的名称。
 * 只读、失败即返回空串：反查不到时由调用方归入「其他」，不影响导入本身。
 */
async function readReverseRelationName(targetId: number, subjectId: number): Promise<string> {
    try {
        const request = new Request(`${BGMAPI_ENDPOINT}/v0/subjects/${targetId}/subjects`, {
            method: 'GET',
            mode: 'cors',
        });
        const response = await FETCHERS.BGMAPI.dispatch(request);
        if (!response.ok) return '';
        const payload = await response.json();
        if (!Array.isArray(payload)) return '';
        const hit = payload.find((raw: any) => raw?.id === subjectId);
        return typeof hit?.relation === 'string' ? entityUnescape(hit.relation) : '';
    } catch {
        return '';
    }
}

/** 按 Bangumi 条目 ID 读取条目，类型以接口返回的 type 为准（用于直接按 ID 添加时自动识别大类）。 */
export async function getSubjectById(subjectId: number): Promise<RelatedSubjectItem> {
    const action = '读取条目';
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
        throw new Error(`${action}失败：条目 ID 无效`);
    }
    let response: Response;
    try {
        const request = new Request(`${BGMAPI_ENDPOINT}/v0/subjects/${subjectId}`, {
            method: 'GET',
            mode: 'cors',
        });
        response = await FETCHERS.BGMAPI.dispatch(request);
    } catch (error) {
        throw subjectRequestError(action, error);
    }
    const payload = await readSubjectApiJson(response, action);
    const item = toRelatedSubjectItem(payload);
    if (!item) {
        throw new Error(`${action}失败：条目不存在、类型不受支持或响应格式异常`);
    }
    return item;
}

async function getWikiHistory(cat: string, username: string, page: number): Promise<{ ids: number[], maxPage: number }> {
    const url = `${CORS_ENDPOINT}/user/${username}/${cat}${page > 1 ? `?page=${page}` : ''}`;
    const request = new Request(url, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMWeb.dispatch(request);
    const text = await response.text();
    const dom = new DOMParser().parseFromString(text, 'text/html');
    const els = dom.querySelectorAll('#columnA li > h6 > a')
    const pageEls = dom.querySelectorAll('#columnA .page_inner > a[href]');
    return {
        ids: Array.from(els).map((el) => parseInt(el.getAttribute('href')!.split('/').pop()!)),
        maxPage: Math.max(...Array.from(pageEls).map((el) => parseInt(el.getAttribute('href')!.split('=').pop()!))) || 1
    };
}

export async function getWikiHistorySubjectPersonRelaSIDList(username: string, page: number): Promise<{ ids: number[], maxPage: number }> {
    return await getWikiHistory('wiki/subject_person_relation', username, page);
}

export async function getWikiHistoryPersonPIDList(username: string, page: number): Promise<{ ids: number[], maxPage: number }> {
    return await getWikiHistory('wiki/person', username, page);
}

export async function getUserNickname(username: string): Promise<string> {
    const request = new Request(`${BGMAPI_ENDPOINT}/v0/users/${username}`, { method: 'GET', mode: 'cors' });
    const response = await FETCHERS.BGMAPI.dispatch(request);
    const result = await response.json();
    return result.nickname;
}


interface WriteSessionState {
    nickname: string;
    userID: number;
    expiresAt: number;
    isWikiEditor: boolean;
}

export interface SubjectInfoWrite {
    type?: number;
    platform?: number;
    name?: string;
    infobox?: string;
    summary?: string;
    nsfw?: boolean;
    metaTags?: string[];
}

export interface SubjectEpInfoWrite {
    disc?: number;
    ep?: number;
    name?: string;
    nameCN?: string;
}

export interface PersonInfoWrite {
    name?: string;
    infobox?: string;
    summary?: string;
}

export async function getWriteSessionState(token: string): Promise<WriteSessionState> {
    const request = new Request(`${WRITE_GATEWAY_ENDPOINT}/client_hello`, auth(token, { method: 'GET', mode: 'cors' }));
    const response = await FETCHERS.BGMPrivateAPI.dispatch(request);
    const result = await response.json();
    return result as WriteSessionState;
}

export async function postSubjectInfo(token: string, subjectInfo: SubjectInfoWrite): Promise<number | string> {
    const body = JSON.stringify(Object.assign({ summary: '', nsfw: false, platform: 0 }, subjectInfo));
    const request = new Request(`${WRITE_GATEWAY_ENDPOINT}/p1/wiki/subjects`, auth(token, {
        method: 'POST', mode: 'cors', body: body, headers: { 'Content-Type': 'application/json' }
    }));
    const response = await FETCHERS.BGMPrivateAPI.dispatch(request);
    const error = await handleEditError(response);
    if (error) { return error; }
    const result = await response.json();
    return result.subjectID;
}

export async function patchSubjectInfo(token: string, subjectID: number, commitMessage: string, subjectInfo: SubjectInfoWrite): Promise<void | string> {
    const body = JSON.stringify({
        commitMessage,
        subject: subjectInfo
    });
    const request = new Request(`${WRITE_GATEWAY_ENDPOINT}/p1/wiki/subjects/${subjectID}`, auth(token, {
        method: 'PATCH', mode: 'cors', body: body, headers: { 'Content-Type': 'application/json' }
    }));
    const response = await FETCHERS.BGMPrivateAPI.dispatch(request);
    const error = await handleEditError(response);
    if (error) { return error; }
}

export async function patchPersonInfo(token: string, personID: number, commitMessage: string, personInfo: PersonInfoWrite): Promise<void | string> {
    const body = JSON.stringify({
        commitMessage,
        person: personInfo
    });
    const request = new Request(`${WRITE_GATEWAY_ENDPOINT}/p1/wiki/persons/${personID}`, auth(token, {
        method: 'PATCH', mode: 'cors', body: body, headers: { 'Content-Type': 'application/json' }
    }));
    const response = await FETCHERS.BGMPrivateAPI.dispatch(request);
    const error = await handleEditError(response);
    if (error) { return error; }
}

async function handleEditError(response: Response): Promise<string> {
    if (response.status === 401 || response.status === 500) {
        const result = await response.json();
        return `[${result.code}] ${result.message}`;
    }
    return '';
}

function normalizePfpUrl(url: string): string {
    return url.replace(/\?r=\d+$/, '').replace('/pic/crt/s', '/pic/crt/l');
}

const ENTITY_MAP: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };
const RE_ENTITY = new RegExp(Object.keys(ENTITY_MAP).join('|'), 'g');
function entityUnescape(str: string): string {
    return str.replaceAll(RE_ENTITY, (match) => ENTITY_MAP[match]);
}

function auth(token: string, req: RequestInit = {}): RequestInit {
    const headers = req.headers ?? {};
    return {
        ...req,
        headers: {
            ...headers,
            Authorization: `Bearer ${token}`
        }
    };
}

/**
 * Fetcher class to limit the number of concurrent requests for a single endpoint.
 */
class Fetcher {
    private queue: [Request, (response: Response) => void, (error: unknown) => void][] = [];
    private running = false;
    constructor(private waitTime: number) { }

    async dispatch(request: Request): Promise<Response> {
        return new Promise((resolve, reject) => {
            this.queue.push([request, resolve, reject]);
            this.try_process();
        });
    }
    async try_process() {
        if (this.running) {
            return;
        }
        this.running = true;
        while (true) {
            const rr = this.queue.shift();
            if (rr === undefined) {
                break;
            }
            const [request, resolve, reject] = rr;
            const startTime = Date.now();
            try {
                resolve(await fetch(request));
            } catch (e) {
                // 单次请求失败只影响该请求本身,不能让队列卡死
                // (否则后续所有 dispatch 会永久挂起,同步流程无限转圈)
                reject(e);
            }
            const elapsedTime = Date.now() - startTime;
            if (elapsedTime < this.waitTime) {
                await new Promise((r) => setTimeout(r, this.waitTime - elapsedTime));
            }
        }
        this.running = false;
    }
}

const FETCHERS = {
    BGMAPI: new Fetcher(300),
    BGMPrivateAPI: new Fetcher(300),
    BGMWeb: new Fetcher(500),
}
