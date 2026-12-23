import type { CreditLineCandidate } from "./common";
import { PREFIXABLE_ROLES } from "./common";
import { instrumentRole } from "$lib/instruments";

/**
 * 歌词头 / 专辑简介里的「职位：人名」解析（网易云与 QQ 音乐共用）。
 *
 * 第三方音乐站把制作人员写在两种地方：歌词的头几行，以及专辑简介里的整段清单。
 * 这里只负责「从原文里认出候选行」，不做任何取舍：是否采用、对应哪个职位，由维基人
 * 在 `CreditReviewDialog` 里逐曲逐行决定。未识别的职位一旦被采用，一律写成
 * `custom-<原文标签>`（项目既有的自定义职位写法）。
 *
 * 中文站常把中文和英文并排写（`制谱 Music Copyist：彭龙飞 Landon Peng`），这里按
 * 「中文 + 空格 + 英文」的固定形态把标签与人名都裁成中文，团体括号 `(HOYO-MiX)` 保留；
 * 纯英文/日文写法（`Produced by`、`カムパネルラ`）原样不动。乐器类标签由
 * `$lib/instruments.ts` 的词表识别成 `乐器-<乐器>`，识别不了才落到 custom。
 *
 * 两个源的头部长相不同，用 `LyricCreditOptions` 表达差异，默认值就是网易云的行为：
 * 网易云第一行就是职位行；QQ 音乐前面还有「曲名 - 歌手」首行，Instrumental 曲目的
 * 「歌词」甚至是整段没有时间戳的纯文本块，而且带 `乐器独奏 Solo：` 这类空人名的分组标签。
 */

/** 确认窗口里可选的正式职位（与 postprocess 的 Role 枚举保持一致） */
export const FORMAL_ROLES = [
    "艺术家", "作词", "作曲", "编曲", "制作人", "混音", "母带制作", "录音",
    "声乐", "和声", "合唱", "乐器", "人声编辑", "人声指导", "音响监督",
    "插图", "设计", "原作", "脚本", "出版方", "厂牌", "客串", "念白/旁白",
];

/**
 * 歌词头标签 -> 正式职位。只收「明确的等价写法」；
 * 发行 / 出版 / OP / SP / 出品 / 监制 / 统筹 / 企划 / 调校 / 后期
 * 这些站上常见但语义含糊的标签故意不入表，留给人工判断。
 * 具体乐器也不在这张表里：它们走 `$lib/instruments.ts` 的词表，识别成 `乐器-<乐器>`。
 *
 * 带子职位的写法（`录音-录音棚`、`声乐-人声`）只加在语义已经明确的一侧：
 * `录音棚`/`Recording Studio` 一定是录音场地，`人声`/`Voice` 一定是声乐轨，
 * 落到子职位比落到裸职位更有信息量，也和站点既有的 `基础职位-子职位` 语法一致。
 */
const LYRIC_ROLE_ALIASES: Record<string, string> = {
    "作词": "作词", "作詞": "作词", "词": "作词", "詞": "作词",
    "lyrics": "作词", "lyric": "作词", "lyricist": "作词", "lyricists": "作词",
    "作曲": "作曲", "曲": "作曲",
    "music": "作曲", "composer": "作曲", "composers": "作曲", "composed by": "作曲",
    "编曲": "编曲", "編曲": "编曲", "arrangement": "编曲", "arranger": "编曲", "arranged by": "编曲",
    "和声编排": "编曲-和声编排", "voicing arrangement": "编曲-和声编排",
    "弦乐编写": "编曲-弦乐编写", "strings arrangement": "编曲-弦乐编写",
    "钢琴编写": "编曲-钢琴编写", "piano arrangement": "编曲-钢琴编写",
    "制作人": "制作人", "producer": "制作人", "produced by": "制作人",
    "混音": "混音", "混音师": "混音", "混音工程师": "混音", "mixing": "混音", "mix": "混音", "mixed by": "混音",
    "母带": "母带制作", "母带制作": "母带制作", "母带工程师": "母带制作-母带工程师", "母带工程": "母带制作",
    "mastering": "母带制作", "mastered by": "母带制作",
    "录音": "录音", "錄音": "录音", "录音师": "录音-录音师", "录音工程师": "录音", "recording": "录音", "recorded by": "录音",
    "录音棚": "录音-录音棚", "录音室": "录音-录音棚", "recording studio": "录音-Recording Studio",
    "录音承办人": "录音-录音承办人", "录音监督": "录音-录音监督",
    "声乐": "声乐", "演唱": "声乐-演唱", "vocal": "声乐-演唱", "vocals": "声乐-演唱", "vocalist": "声乐-演唱",
    "人声": "声乐-人声", "voice": "声乐-Voice",
    "和声": "和声", "和聲": "和声", "background vocals": "和声", "backing vocals": "和声",
    "合唱": "合唱", "choir": "合唱", "chorus": "合唱",
    "无音区少年团": "合唱-无音区少年团",
    "乐器": "乐器", "演奏": "乐器", "instrument": "乐器", "instruments": "乐器", "instrumental": "乐器",
    "插图": "插图", "插画": "插图", "illustration": "插图", "illust": "插图", "illustrator": "插图",
    "设计": "设计", "design": "设计", "designer": "设计",
    "原作": "原作", "original": "原作",
    "脚本": "脚本", "script": "脚本",
    "出版方": "出版方", "publisher": "出版方",
    "厂牌": "厂牌", "label": "厂牌",
    "客串": "客串", "featuring": "客串", "featured": "客串",
    "念白人声": "念白/旁白", "念白": "念白/旁白", "旁白": "念白/旁白",
    "人声编辑": "人声编辑", "vocal edit": "人声编辑", "vocal editing": "人声编辑",
    "人声指导": "人声指导", "vocal direction": "人声指导",
    "音响监督": "音响监督", "sound direction": "音响监督", "sound director": "音响监督",
};

/** 来源写法与用户采用的署名不同时，只收录有明确参照的名称 */
const CREATOR_SOURCE_ALIASES: Record<string, string> = {
    "林昱Evan": "林昱",
    "SaltySalt": "Salty Salt",
    "Sachiko Miyano": "宮野幸子",
};

/** 拉丁字母：双语写法「中文 + 空格 + 英文」的分界 */
const RE_LATIN = /[A-Za-z]/;


/**
 * 头部解析的源差异。
 *
 * - `leadingNoiseLines`：头部开始前允许跳过的「不是职位行」的行数。网易云的歌词头
 *   第一行就是职位行（0）；QQ 音乐前面还有一行「曲名 - 歌手」或「曲名（Instrumental）」。
 * - `plainText`：歌词完全没有时间戳时按纯文本行解析。QQ 音乐的 Instrumental 曲目
 *   把 credits 块原样当歌词返回，一行时间戳都没有。
 * - `skipEmptyRoles`：人名为空的职位行（QQ 的 `乐器独奏 Solo：`）后面才是真正的
 *   职位行，跳过继续；网易云遇到这种行就地结束（那通常是正文开始了）。
 */
export interface LyricCreditOptions {
    leadingNoiseLines?: number;
    plainText?: boolean;
    skipEmptyRoles?: boolean;
}

interface LyricLine {
    /** 秒；yrc 的行时间拿不到具体值，统一按 0（头部都在最前面） */
    time: number;
    text: string;
}

/**
 * 从歌词里收集「职位 : 人名」候选行。
 *
 * 只看歌词最前面的几行：歌词头都是 `[00:00.000] 作词 : X` 这种连号时间戳，
 * 正文第一句出现时头部就结束了，所以遇到第一行不像职位行就停——不做全文扫描，
 * 也就不存在把歌词正文当职员的风险以外的猜测。正文里带冒号的句子偶尔会被收进来，
 * 但那也只是窗口里多一条默认不勾选的未识别行，不会自己写进曲目列表。
 */
export function parseLyricCredits(text: string, options: LyricCreditOptions = {}): CreditLineCandidate[] {
    if (!text) return [];

    const leadingNoiseLines = options.leadingNoiseLines ?? 0;
    const skipEmptyRoles = options.skipEmptyRoles ?? false;

    const candidates: CreditLineCandidate[] = [];
    let skipped = 0;
    let started = false;

    for (const line of lyricLines(text, options)) {
        if (!line.text) continue;
        if (isInstrumentalNotice(line.text)) continue;

        // 人名一侧不设长度上限：`作曲 : A / B / C / D / E` 动辄一百多字，
        // 旧上限会让这一行匹配失败、进而把后面所有职位行都截掉（只剩第一行）
        const shape = looksLikeRoleLine(line.text);
        if (!shape) {
            // 头部开始前的无关行（QQ 的「曲名 - 歌手」首行）按上限跳过，之后一律停
            if (!started && skipped < leadingNoiseLines) {
                skipped++;
                continue;
            }
            break;
        }
        started = true;

        // 两级职位叠写（`合唱 Choir：童声合唱指挥…：李烨琳`）：先按子职位合并再切人名
        const nested = splitNestedRole(shape.label, shape.names);
        const names = splitNames(nested ? nested.names : shape.names);
        if (names.length === 0) {
            // 空人名的分组标签后面才是真正的职位行
            if (skipEmptyRoles) continue;
            break;
        }

        if (nested) {
            candidates.push({
                raw: line.text.trim(),
                label: shape.label,
                names,
                role: nested.role,
                flag: 'nested-role'
            });
            continue;
        }

        pushCandidates(candidates, shape.rawLabel, shape.label, names, line.text.trim());
    }

    return candidates;
}

/**
 * 一段自由文本 -> 「职位行区块」+ 其余正文。
 *
 * QQ 音乐的专辑简介有两种形态：整段就是制作人员清单，或者先一行正文再跟一整段清单。
 * 这里把连续的那一段职位行切出来交给确认窗口，剩下的正文才写进条目的简介字段——
 * 否则那几十行「职位：人名」会原样糊进简介里。
 */
export function splitCreditBlock(text: string): { prose: string; creditText: string } {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((line) => looksLikeRoleLine(line.trim()) !== null);
    if (start < 0) return { prose: text.trim(), creditText: "" };

    let end = start;
    for (let i = start; i < lines.length; i++) {
        const line = lines[i].trim();
        // 区块里的空行不断开（有的简介会在分组之间空一行）
        if (!line) continue;
        if (!looksLikeRoleLine(line)) break;
        end = i + 1;
    }

    const creditText = lines.slice(start, end).join("\n");
    const prose = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
    return { prose, creditText };
}

/** 去掉时间戳与逐字标记，只留「这一行的文字」 */
function lyricLines(text: string, options: LyricCreditOptions = {}): LyricLine[] {
    const lines: LyricLine[] = [];

    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;

        const lrc = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\](.*)$/.exec(line);
        if (lrc) {
            const millis = lrc[3] ? parseInt(lrc[3].padEnd(3, "0"), 10) : 0;
            lines.push({
                time: parseInt(lrc[1], 10) * 60 + parseInt(lrc[2], 10) + millis / 1000,
                text: stripWordTiming(lrc[4]),
            });
            continue;
        }

        // yrc：`[起始毫秒,时长](字起点,字时长,0)字…`，把逐字标记去掉就是整行文字
        const yrc = /^\[\d+,\d+\](.*)$/.exec(line);
        if (yrc) {
            lines.push({ time: 0, text: stripWordTiming(yrc[1]) });
            continue;
        }

        // [ti:xxx] / [by:xxx] / [offset:0] 之类的元信息，忽略
        if (/^\[.*\]$/.test(line)) continue;

        // 纯文本歌词（QQ 音乐把整段 credits 块当歌词返回时，一行时间戳都没有）
        if (options.plainText) lines.push({ time: 0, text: line });
    }

    return lines;
}

/** 整段文本的纯文本（去时间戳 / 逐字标记），给确认窗口里对照原文用 */
export function plainLyric(text: string): string {
    return lyricLines(text, { plainText: true })
        .map((line) => line.text)
        .filter(Boolean)
        .join("\n");
}

function stripWordTiming(text: string): string {
    return text.replace(/\(\d+,\d+,\d+\)/g, "").trim();
}

function isInstrumentalNotice(text: string): boolean {
    return /纯音乐|纯音樂|请欣赏|請欣賞|没有填词|沒有填詞|instrumental/i.test(text);
}

/**
 * 歌词头的标签可以有日文长职位、括注或暂未收录的写法。这里只排除明显是句子的标签，
 * 能否映射到正式职位不影响它是不是一条待确认的 credits。
 */
function looksLikeRoleLabel(label: string): boolean {
    if (!label) return false;
    if (isWritableRoleId(label)) return true;
    if (/[。！？!?]/.test(label)) return false;
    return label.length > 1 || recognizeCreditRole(label).recognized;
}

interface RoleLine {
    /** 原文里的职位标签（可能带英文） */
    rawLabel: string;
    /** 只留中文后的标签 */
    label: string;
    /** 冒号后面那一侧的原文（人名为空时是空串，`乐器独奏 Solo：` 这类分组标签） */
    names: string;
}

/**
 * 判断一行是不是「职位 : 人名」的形状，是则把两侧拆开。
 *
 * 只做形状判断（不含人名切分与职位映射），`parseLyricCredits` 与 `splitCreditBlock`
 * 共用它，免得「什么算职位行」出现两套规则。
 */
function looksLikeRoleLine(text: string): RoleLine | null {
    const m = /^([^:：]{1,40})[:：]\s*(.*)$/.exec(text);
    if (!m) return null;

    // 双语标签（`录音棚 Recording Studio`）会超过旧上限；先归一成中文再判断
    const rawLabel = m[1].trim();
    const label = isWritableRoleId(rawLabel) ? rawLabel : toChineseLabel(rawLabel);
    if (!looksLikeRoleLabel(label)) return null;

    return { rawLabel, label, names: m[2] };
}

function lookupRole(label: string): string | null {
    return LYRIC_ROLE_ALIASES[label.toLowerCase()] ?? null;
}

/**
 * 职位文本 -> 正式职位：先查职位别名表，再查乐器词表（`巴扬` → `乐器-巴扬`）。
 *
 * 导出给确认窗口的 `toRoleId` 用：自动识别与人工手填必须落在同一套映射上，
 * 否则窗口里手打「人声」「录音棚」会和自动识别结果分叉。
 */
function isWritableRoleId(text: string): boolean {
    if (text.startsWith("custom-")) return text.length > "custom-".length;
    if ((FORMAL_ROLES as readonly string[]).includes(text)) return true;
    return PREFIXABLE_ROLES.some((base) => text.startsWith(`${base}-`) && text.length > base.length + 1);
}

/**
 * 职位标签 -> 可写入的规范 ID。已经合法的 ID 不经过双语裁剪或别名转换，
 * 因而保留来源写出的子职位、拉丁字母、编号甚至拼写。
 */
export function recognizeCreditRole(label: string): { roleId: string; recognized: boolean } {
    const raw = label.trim();
    if (!raw) return { roleId: "", recognized: false };
    if (isWritableRoleId(raw)) return { roleId: raw, recognized: true };

    const normalized = toChineseLabel(raw);
    const roleId = lookupRole(normalized) ?? instrumentRole(normalized);
    if (roleId) return { roleId, recognized: true };
    return { roleId: `custom-${normalized || raw}`, recognized: false };
}

export function lookupLyricRole(label: string): string | null {
    return lookupRole(label) ?? instrumentRole(label);
}

/** 人名只按分隔符切，连接词（feat. / & 之类）留给后续既有逻辑处理 */
export function splitNames(text: string): string[] {
    return Array.from(
        new Set(
            text
                .split(/[\/／、＆&;；]+/)
                .map((s) => toChineseCreatorName(s))
                .filter(Boolean)
        )
    );
}

/**
 * 职位标签只留中文：`制谱 Music Copyist` → `制谱`、`混音师 MixingEngineer` → `混音师`。
 * 纯英文标签（`Produced by`）原样返回，交给职位表按英文别名匹配。
 */
export function toChineseLabel(label: string): string {
    const text = label.trim();
    const i = text.search(/[A-Za-z]/);
    if (i <= 0) return text;
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text.slice(0, i))) return text;

    // 中文前缀可能以括注/分隔符收尾（`巴扬（Bayan）`），一并去掉
    const head = text
        .slice(0, i)
        .trim()
        .replace(/[\s・、,，/／&＆+＋\-…—:：;；·（(【\[]+$/, "");
    return head || text;
}

/**
 * 人名只留中文、保留末尾团体括号：
 * `李洋 Yang Lee (HOYO-MiX)` → `李洋 (HOYO-MiX)`、`伦敦交响乐团 London Symphony Orchestra` → `伦敦交响乐团`。
 * 没有中文、或中文之后没有英文的写法（`Robert Ziegler`、`HOYO-MiX`、`カムパネルラ`）原样返回。
 */
export function toChineseCreatorName(name: string): string {
    const text = name.trim();
    if (!text) return text;

    const known = CREATOR_SOURCE_ALIASES[text];
    if (known) return known;

    const atCircle = /^(.+?)\s*@\s*(.+)$/.exec(text);
    if (atCircle && !text.startsWith("《")) return `${atCircle[1].trim()} @${atCircle[2].trim()}`;

    // 末尾括号可能是别名或团体名，单独保留；全角括号归一成参考写法。
    const m = /^(.*?)\s*[（(]\s*([^（）()]*?)\s*[）)]$/.exec(text);
    const main = m ? m[1].trim() : text;
    const group = m ? m[2].trim() : "";

    const cjk = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}·・ー]`;
    const cjkName = new RegExp(`^(${cjk}+(?:\\s+${cjk}+)*)(?:\\s+([A-Za-z].*))?$`, "u").exec(main);
    if (!cjkName || !/\p{Script=Han}|\p{Script=Kana}/u.test(cjkName[1])) return text;

    const primary = cjkName[1].replace(/\s+/g, "");
    if (!primary) return text;
    return group ? `${primary} (${group})` : primary;
}

/**
 * 一条「标签 : 人名」可能是合并写法（`作词/作曲 : A`、`作曲 Composer/编曲 Arranger : A`）。
 * 只有每一片都是已知职位时才拆成多行——拆不动就整条当未识别。
 *
 * 切片用的是**原文标签**（`rawLabel`）：`作曲 Composer/编曲 Arranger` 这种写法要先按
 * `/` 切开再各自留中文，否则「第一个拉丁字母之后全裁掉」会把 编曲 整个丢掉。
 */
function pushCandidates(
    out: CreditLineCandidate[],
    rawLabel: string,
    label: string,
    names: string[],
    raw: string
): void {
    if (isWritableRoleId(rawLabel)) {
        out.push({ raw, label: rawLabel, names, role: rawLabel });
        return;
    }
    const parts = rawLabel
        .split(/[\/／＆&、]/)
        .map((s) => toChineseLabel(s.trim()))
        .filter(Boolean);
    if (parts.length > 1) {
        const roles = parts.map(resolveRole);
        if (roles.every((role) => role !== null)) {
            parts.forEach((part, i) => {
                out.push({ raw, label: part, names, role: roles[i] });
            });
            return;
        }
    }

    out.push({ raw, label, names, role: recognizeCreditRole(label).roleId });
}

/**
 * 两级职位叠写：`合唱 Choir：童声合唱指挥 Children's Choir Conductor：李烨琳 Yelin Li`
 * → `合唱-童声合唱指挥：李烨琳`。
 *
 * 只认「基础职位可带子职位 + 中间那段像个职位标签」的形状，普通的 `职位：人名`
 * 不会进这里。写法极少见，认出来之后会在确认窗口里标 `两级职位`，让人复核。
 */
function splitNestedRole(label: string, nameText: string): { role: string; names: string } | null {
    const base = resolveRole(label);
    if (!base || !(PREFIXABLE_ROLES as readonly string[]).includes(base)) return null;

    const m = /^([^:：]{1,40})[:：]\s*(.+)$/.exec(nameText.trim());
    if (!m) return null;

    // 子职位也按同一套规则只留中文（`童声合唱指挥 Children's Choir Conductor`）
    const sub = toChineseLabel(m[1].trim());
    if (!sub || !looksLikeRoleLabel(sub)) return null;

    return { role: `${base}-${sub}`, names: m[2].trim() };
}

/** 标签 -> 正式职位：先查职位别名表，再查乐器词表（`巴扬` → `乐器-巴扬`） */
function resolveRole(label: string): string | null {
    const result = recognizeCreditRole(label);
    return result.recognized ? result.roleId : null;
}

/** 同一曲目里同一个正式职位出现多次时合并人名（未识别的行各自保留，便于分别判断） */
export function mergeCandidates(lines: CreditLineCandidate[]): CreditLineCandidate[] {
    const merged: CreditLineCandidate[] = [];
    const byRole = new Map<string, CreditLineCandidate>();

    for (const line of lines) {
        const existing = byRole.get(line.role);
        if (existing) {
            existing.names = Array.from(new Set([...existing.names, ...line.names]));
            // 合并后仍保留「需要复核」的标记，不然合并会把它抹掉
            if (line.flag && !existing.flag) existing.flag = line.flag;
            continue;
        }
        const copy: CreditLineCandidate = { ...line, names: [...line.names] };
        byRole.set(line.role, copy);
        merged.push(copy);
    }

    return merged;
}