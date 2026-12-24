/**
 * 曲名 / 专辑名 / 版本特性的共用规则（网易云与 QQ 音乐共用）。
 *
 * 两个源的标题写法高度相似：中英并列、末尾括注、双语别名。这些规则与源的接口结构无关，
 * 只跟「维基上该写成什么」有关，所以单独放一处维护。
 */

/** 拉丁字母：双语写法「中文 + 空格 + 英文」的分界 */
const RE_LATIN = /[A-Za-z]/;
/** 汉字（不含假名），用来判断「有没有中文可留」 */
const RE_HAN = /\p{Script=Han}/u;
/** 假名：带假名的一侧是日文，不是「另一语言的标题」 */
const RE_KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** 厂牌名里带分隔符时用书名号括起来，否则写进曲目列表会被拆成多个人 */
const RE_LABEL_SEP = /[ 　\t&＆:：\/・、；,]/;
const RE_LATIN_SPACE = /[A-Za-z] [A-Za-z]/;

/** 专辑 `type` / `album_type` -> Infobox「版本特性」的取值（默认不写，选项默认关） */
export const TYPE2FORMAT: Record<string, string> = {
    "专辑": "Album",
    "album": "Album",
    "录音室专辑": "Album",
    "录音室": "Album",
    "single": "Single",
    "单曲": "Single",
    "ep": "EP",
    "精选集": "Compilation",
    "合辑": "Compilation",
    "compilation": "Compilation",
    "原声带": "Soundtrack",
    "soundtrack": "Soundtrack",
};

/** 曲名/专辑名的处理开关，都由导入选项决定 */
export interface TitleOptions {
    /** 「别名」开关：网页上的别名/翻译名补进 `// 注释`、专辑别名写进 Infobox */
    alias: boolean;
    /** 中英并列的曲名/专辑名只留中文，另一语言进曲目注释 / 专辑别名 */
    splitTitle: boolean;
}

/** 汉字个数（`（日）` 只有 1 个，`(Live)` 是 0 个） */
function hanCount(text: string): number {
    return text.replace(/[^\p{Script=Han}]/gu, "").length;
}

/** 纯拉丁的一侧（英文原名），带汉字/假名的就不算 */
function isLatinOnly(text: string): boolean {
    return RE_LATIN.test(text) && !RE_HAN.test(text) && !RE_KANA.test(text);
}

/**
 * 曲名末尾的括注 `X（Y）`：
 * - `Y` 有两个以上汉字 → 中文括注（`Silhouette in the Waves (换装pv「浮夏丽影」配乐)`）；
 * - `X` 是中文而 `Y` 是纯拉丁 → 括号里是英文原名（`明日殇歌（Requiem Realm）`）；
 * - `（日）`、`(Live)`、`(Bayan Version)` 这类是曲名的组成部分，不动。
 */
function splitTrailingParen(name: string): { main: string; note: string } | null {
    const m = /^(.*?)\s*[（(]\s*([^（）()]{1,80})\s*[）)]$/.exec(name.trim());
    if (!m) return null;

    const main = m[1].trim();
    const note = m[2].trim();
    if (!main || !note) return null;
    if (hanCount(note) >= 2) return { main, note };
    if (RE_HAN.test(main) && !RE_HAN.test(note) && isLatinOnly(note)) return { main, note };

    return null;
}

/**
 * 「中文 + 空格 + 英文」的并列标题：`原神-悯宥慈怜之垠 Where Mercy Endures`。
 * 中文那一侧不能带拉丁字母，英文那一侧要是纯拉丁（`明日殇歌 feat. 初音ミク` 不拆）。
 */
function splitBilingual(name: string): { zh: string; en: string } | null {
    const text = name.trim();
    const i = text.search(RE_LATIN);
    if (i <= 0) return null;

    const zh = text.slice(0, i).trim();
    const en = text.slice(i).trim();
    if (!zh || !en || !RE_HAN.test(zh) || RE_LATIN.test(zh)) return null;
    if (!isLatinOnly(en)) return null;

    return { zh, en };
}

/** 末尾的 `(instrumental)` 是版本后缀，不是英文副标题或别名。 */
function detachInstrumentalSuffix(name: string): { base: string; suffix: string } | null {
    const match = /^(.*?)\s*[（(]\s*(instrumental)\s*[）)]\s*$/i.exec(name.trim());
    const base = match?.[1].trim();
    return match && base ? { base, suffix: ` (${match[2]})` } : null;
}

/** 来源有时把 instrumental 单独放在副标题里；这时它同样属于版本后缀。 */
function altInstrumentalSuffix(altName: string): string {
    const match = /^[（(]?\s*(instrumental)\s*[）)]?$/i.exec(altName.trim());
    return match ? ` (${match[1]})` : '';
}

/** 确认窗口的只读来源初值：版本后缀只跟在正式曲名后，英文副标题不再重复它。 */
export function splitReviewTitle(name: string): { zh: string; en: string } {
    const text = String(name ?? '').trim();
    const instrumental = detachInstrumentalSuffix(text);
    const parts = albumBilingual(instrumental?.base ?? text);
    if (parts) return { zh: `${parts.zh}${instrumental?.suffix ?? ''}`, en: parts.en };
    return { zh: instrumental ? `${instrumental.base}${instrumental.suffix}` : text, en: '' };
}

/**
 * 曲名 -> 标题与 `// 注释`。
 *
 * 「中英并列」勾上时，`英文（中文）`、`中文（英文）`、`中文 英文` 一律把另一语言挪进
 * 注释；「别名」勾上时源站给出的另一个名字（网易云的翻译名/别名、QQ 音乐的副标题）
 * 也补进注释。两个开关任一即可拆括注，免得关掉别名后 `英文（中文）` 的括号留在标题里。
 * 末尾的 instrumental 始终留在正式曲名中，不参与别名或副标题的拆分。
 */
export function trackTitleOf(
    name: string,
    altName: string,
    opts: TitleOptions
): { title: string; comment: string } {
    const raw = name.trim();
    const alt = altName.trim();
    const instrumental = detachInstrumentalSuffix(raw);
    const remainingAlt = altInstrumentalSuffix(alt) ? '' : alt;
    const suffix = instrumental?.suffix ?? altInstrumentalSuffix(alt);
    const rawBase = instrumental?.base ?? raw;
    const paren = opts.splitTitle || opts.alias ? splitTrailingParen(rawBase) : null;
    const base = paren ? paren.main : rawBase;
    const bilingual = opts.splitTitle ? splitBilingual(base) : null;
    const aliasName = opts.splitTitle || opts.alias ? remainingAlt : "";

    const comment = Array.from(
        new Set([paren?.note ?? "", bilingual?.en ?? "", aliasName].filter(Boolean))
    ).join(" // ");

    return { title: `${bilingual ? bilingual.zh : base}${suffix}`, comment };
}

/**
 * 专辑名同理，但专辑没有注释字段，英文并进 `|别名=`。
 * `X（Y）` 只在「X 是中文、Y 是纯拉丁」时拆（`X（中文注释）` 更像注释，保持原样）。
 */
export function albumBilingual(name: string): { zh: string; en: string } | null {
    const paren = splitTrailingParen(name);
    if (paren) {
        if (RE_HAN.test(paren.main) && !RE_LATIN.test(paren.main) && isLatinOnly(paren.note)) {
            return { zh: paren.main, en: paren.note };
        }
        return null;
    }

    return splitBilingual(name);
}

/** 厂牌名里带分隔符时用书名号括起来（`《Sony Music》`），否则直接写 */
export function quoteLabel(name: string): string {
    return RE_LABEL_SEP.test(name) && !RE_LATIN_SPACE.test(name) ? `《${name}》` : name;
}

/** 简介里混着 `<br>` 和 HTML 实体，粗洗一遍即可 */
export function cleanIntro(raw: string): string {
    return raw
        .replace(/\r\n?/g, "\n")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|h\d)>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/[ \t\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}