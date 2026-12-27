import type { ImportSource, AutoEditor } from "./common";
import { DefaultDict, discSecondsOf, applyDurationField } from "./common";
import { getSubjectInfo, getSubjectEpInfo, getSubjectRelaPerson, getSubjectRelations, type SubjectInfo, type SubjectRelaPerson } from "$lib/client";
import type { RelatedSubjectItem } from "$lib/subjectRelationTypes";
import { assembleRelease } from "$lib/bangumiUtils";
import { fetchStaffPatch, applyStaffPatchToRelease } from "./staffPatch";

export type PreparedBangumiImport =
    | { supported: false; message: string }
    | {
        supported: true;
        sid: number;
        subjectInfo: SubjectInfo;
        trackInfo: ReturnType<typeof assembleRelease> | null;
        relaIds: number[];
        subjectRelations: RelatedSubjectItem[];
    };

function optionEnabled(value: unknown, defaultValue = true): boolean {
    return value === undefined ? defaultValue : !!value;
}

export class Bangumi implements ImportSource {
    name = "Bangumi";
    match = /^https:\/\/(?:bangumi\.tv|bgm\.tv)\/subject\/(\d+)$/;
    warning = "";
    options = [
        { id: "patch", text: "Patch补丁", default: true },
        { id: "trackList", text: "曲目列表", default: true },
        { id: "credits", text: "制作人员", default: true },
        { id: "length", text: "播放时长", default: true },
        { id: "importRela", text: "导入关联的人物", default: true },
        { id: "titleIntro", text: "标题与简介", default: true },
        { id: "metaTags", text: "维基标签", default: true },
        { id: "infobox", text: "Infobox", default: true },
        { id: "infoboxPreserve", text: "Infobox 原样保留（不合并旧字段）", default: true },
        { id: "infoBoxCreditsLocked", text: "Infobox credits 自动同步上锁", default: true },
        { id: "infoboxKeepRelaField", text: "保留「艺术家」字段的内容", default: false },
        { id: "infoboxOverride", text: "完全覆写现有的 Infobox（取消原样保留后生效）", default: false },
    ];

    private sid: number = 0;
    private subjectInfo: Promise<SubjectInfo> | null = null;

    async load(url: string): Promise<string> {
        this.sid = parseInt(this.match.exec(url)![1]);
        this.subjectInfo = getSubjectInfo(this.sid);
        const si = await this.subjectInfo;
        return si.typeID === 3 ? si.name : "……不对，这不是音乐条目。";
    }

    /**
     * 先完成全部读取，并把关联人物写入关联库；此时不改编辑区。
     * 新路由可在此之后安全地丢弃旧草稿，再由 commit 一次性写入新条目。
     */
    async prepare(opts: { [key: string]: any }, editor: AutoEditor): Promise<PreparedBangumiImport> {
        this.subjectInfo ??= getSubjectInfo(this.sid);
        const subjectInfo = await this.subjectInfo;
        if (subjectInfo.typeID !== 3) {
            return { supported: false, message: "这不是音乐条目啦！" };
        }

        const wantsTrackInfo = optionEnabled(opts.trackList) || optionEnabled(opts.credits);
        const wantsRela = optionEnabled(opts.importRela);
        const relaPromise = wantsTrackInfo || wantsRela
            ? getSubjectRelaPerson(this.sid)
            : Promise.resolve(null);
        const epPromise = wantsTrackInfo
            ? getSubjectEpInfo(this.sid)
            : Promise.resolve(null);
        const patchPromise = wantsTrackInfo && optionEnabled(opts.patch)
            ? fetchStaffPatch(this.sid)
            : Promise.resolve(null);
        // 关联条目不受人物/曲目选项影响；只读取，提交前不碰编辑区。
        const subjectRelationsPromise = getSubjectRelations(this.sid);
        const [eps, relaRaw, patch, subjectRelations] = await Promise.all([epPromise, relaPromise, patchPromise, subjectRelationsPromise]);

        let trackInfo: ReturnType<typeof assembleRelease> | null = null;
        if (wantsTrackInfo) {
            let rela = relaRaw ?? [];
            const [aliasTable, unassociated, instTable] = resolveAlias(subjectInfo.infobox, rela, editor.associableFields);
            function formatRole(role: string, name: string): string {
                let kw = ROLE2KEYWORD[role] || role;
                if (kw === '乐器' && instTable[name]) {
                    kw = `乐器-${instTable[name]}`;
                }
                return kw;
            }
            rela = rela.map(({ name, relation, ...rest }) => {
                let kw = formatRole(relation, name);
                name = aliasTable[relation]?.[name] ?? name; // try using alias
                return { name, relation: kw, ...rest };
            });

            const release = assembleRelease(eps ?? [], rela);

            const relaMap0 = release.credits;
            Object.entries(unassociated).forEach(([role, names]) => {
                if (names.length === 0) return;
                names.forEach(name => {
                    relaMap0[formatRole(role, name)].push(name);
                });
            });

            // 优先采用 Patch 补丁（staff 修复仓库）提供的信息，而不是默认导入的信息。
            // 直接从每首曲目的结构化 trackCredits / epinfo 重建，不使用 rawPatches.editor。
            // 用 import 写法写出：每首曲目按 credits 原顺序单独成行，不被全专辑聚合重排。
            trackInfo = patch ? applyStaffPatchToRelease(patch, release) : release;
        }

        const relaIds = Array.from(new Set((relaRaw ?? []).map((x) => x.id)));
        if (wantsRela && relaIds.length > 0) {
            // 关联库必须先就位，后面的曲目制作人员才能按名字解析到人物。
            await editor.importRela(relaIds);
        }

        return {
            supported: true,
            sid: this.sid,
            subjectInfo,
            trackInfo,
            relaIds,
            subjectRelations,
        };
    }

    commit(prepared: PreparedBangumiImport, opts: { [key: string]: any }, editor: AutoEditor): void {
        if (!prepared.supported) {
            editor.pushWarning(Math.random() < 0.9 ? prepared.message : "什么都导入只会害了你");
            return;
        }

        const wantsTrackInfo = optionEnabled(opts.trackList) || optionEnabled(opts.credits);
        const { name, summary, infobox, metaTags } = prepared.subjectInfo;

        // 先上锁，保证下面的曲目解析/时长同步不会在 Infobox 写入前改动旧内容。
        editor.setInfoBoxCreditsLocked(optionEnabled(opts.infoBoxCreditsLocked));
        editor.setSID(prepared.sid);
        // 整个替换：新草稿只带本次读取到的关联，不与旧的一次性关联混合。
        editor.setSubjectRelations(prepared.subjectRelations);

        if (optionEnabled(opts.titleIntro)) {
            editor.editTitleIntro(name, summary);
        }
        if (optionEnabled(opts.metaTags)) {
            editor.setMetaTags(metaTags);
        }
        if (wantsTrackInfo && prepared.trackInfo) {
            editor.setTrackInfo(prepared.trackInfo, 'import', {
                tracks: optionEnabled(opts.trackList),
                credits: optionEnabled(opts.credits),
            });
            if (optionEnabled(opts.length)) {
                const discSeconds = discSecondsOf(prepared.trackInfo.discs);
                const total = discSeconds.reduce<number>((sum, s) => sum + (s ?? 0), 0);
                applyDurationField(editor, discSeconds, total);
            }
        }
        if (optionEnabled(opts.infobox)) {
            if (optionEnabled(opts.infoboxPreserve)) {
                editor.setInfoBoxRaw(infobox);
            } else {
                editor.setInfoBox(infobox, !!opts.infoboxOverride);
            }
        }
        if (opts.infoboxKeepRelaField) {
            editor.unlinkInfoBoxField('艺术家');
        }
        editor.done();
    }

    async apply(opts: { [key: string]: any }, editor: AutoEditor): Promise<void> {
        const prepared = await this.prepare(opts, editor);
        this.commit(prepared, opts, editor);
    }
}

const ROLE2KEYWORD: Record<string, string> = {
    'unknown': 'UNKNOWN',
}

const RE_SIMPLE_NAME = /^[^（(\[]+$/; // no brackets
const RE_ALIAS_NAME = /^([^（(\[]+)(\([^（(\[]+\)|（[^（(\[、]+）)$/; // `alias(name)`
const RE_CHAR_CV = /^([^（(\[]+)\(CV([.:：])(.+)\)$/; // `charactor(CV:...)`
/// The grief of not having an alias system crystalized...
function resolveAlias(
    infobox: string,
    rela: SubjectRelaPerson[],
    associableFields: Set<string>
): [Record<string, Record<string, string>>, Record<string, string[]>, Record<string, string>] {
    const plain = infobox.split('\n').filter(x => x.startsWith('|')).map(x => x.slice(1).split('='));
    const associable = plain.filter(([k, _]) => associableFields.has(k)) as [string, string][];
    const relaNames = DefaultDict(() => new Set<string>());
    rela.forEach(({ name, relation }) => relaNames[relation].add(name));

    const aliasTable: Record<string, Record<string, string>> = {}; // role -> name -> alias
    const unassociated: Record<string, string[]> = {}; // role -> name[]
    const instTable = instrumentalPreprocess(associable, relaNames);
    associable.forEach(([role, raw]) => {
        if (!(raw.trim())) return;
        const amap: Record<string, string> = {};
        const uarr: string[] = [];
        parseCreatorGroup(raw).forEach((rep) => {
            rep = rep.trim();
            // extract character and cv marker
            let character: string | undefined;
            let cvMarker: string | undefined;
            if (role === '艺术家') {
                const cv_match = rep.match(RE_CHAR_CV);
                if (cv_match) {
                    [, character, cvMarker, rep] = cv_match;
                    rep = rep.trim();
                }
            }
            function cvRep(name: string): string {
                if (!character) return name;
                return `${character}(CV${cvMarker}${name})`;
            }
            // case 1: just name
            if (RE_SIMPLE_NAME.test(rep)) {
                if (!relaNames[role].has(rep)) uarr.push(cvRep(rep));
                else if (character) amap[rep] = cvRep(rep);
                return;
            }
            // case 2: alias(name)
            const alias_match = rep.match(RE_ALIAS_NAME);
            if (alias_match) {
                let [_, alias, name] = alias_match;
                name = name.slice(1, -1);
                alias = alias.trim();
                // putting alias, as unassociated name won't get substituted
                if (!relaNames[role].has(name)) uarr.push(cvRep(alias));
                else amap[name] = cvRep(alias);
            }
        });
        aliasTable[role] = amap;
        unassociated[role] = uarr;
    });
    return [aliasTable, unassociated, instTable];
}

const RE_NAME_INST = /^(.*) \(([^(\[]+)\)$/; // `name (inst)`, expected to be machine-formatted
/// Extract name-instrument mapping and strip instrument from the original string
function instrumentalPreprocess(associable: [string, string][], relaNames: Record<string, Set<string>>): Record<string, string> {
    const instEntry = associable.find(([k, _]) => k === '乐器');
    if (!instEntry || !instEntry[1]) return {};
    const instPersonNames = relaNames['乐器'];
    const frags = instEntry[1].split('、').map(x => x.trim());
    const fragMatches = frags.map(x => x.match(RE_NAME_INST));
    const name2inst: Record<string, string> = {};
    const despined: string[] = [];
    fragMatches.forEach((match, i) => {
        if (!match) return despined.push(frags[i]); // just name
        const [_, name, inst] = match;
        if (instPersonNames.has(inst)) return despined.push(frags[i]); // alias(name)
        // alias(name) (inst)  or  name (inst)
        name2inst[(name.match(RE_ALIAS_NAME)?.[1] ?? name).trim()] = inst;
        despined.push(name);
    });
    instEntry[1] = despined.join('、');
    return name2inst;
}

const bracketMap: Record<string, string> = {
    '（': '）',
    '(': ')',
    '[': ']',
};
/// e.g. 'A (B、C)、D、E [F (G)、H]' => ['B', 'C', 'A (B、C)', 'D', 'F (G)', 'H', 'E [F (G)、H]']
function parseCreatorGroup(s: string): string[] {
    let frag = [];
    let stack: [string, number][] = [['', 0]];
    for (let i = 0; i < s.length; i++) {
        const stackTop = stack[stack.length - 1];
        if (s[i] in bracketMap) {
            stack.push([s[i], i + 1]);
        } else if (s[i] === bracketMap[stackTop[0]]) {
            if (s[stackTop[1] - 1] !== stackTop[0]) { // skip one-entity group
                frag.push(s.slice(stackTop[1], i));
            }
            stack.pop();
        } else if (s[i] === '、') {
            frag.push(s.slice(stackTop[1], i));
            stackTop[1] = i + 1;
        }
    }
    frag.push(s.slice(stack[0][1]));
    return frag;
}
