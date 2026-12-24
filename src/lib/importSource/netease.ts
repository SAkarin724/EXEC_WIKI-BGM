import type {
    AutoEditor,
    CreditLineCandidate,
    CreditReviewData,
    CreditReviewDecision,
    CreditReviewTitleEdit,
    CreditReviewTrack,
    Credits,
    Disc,
    ImportSource
} from "./common";
import {
    applyDurationField,
    discSecondsOf,
    warningTemplate3rdPartyWiki
} from "./common";
import { mergeCandidates, parseLyricCredits, plainLyric } from "./lyricCredits";
import { albumBilingual, cleanIntro, quoteLabel, TYPE2FORMAT, trackTitleOf, type TitleOptions } from "./titles";

/**
 * 网易云音乐专辑导入。
 *
 * 专辑信息与歌词都直连 ncmapi（`access-control-allow-origin: *`，无需自建 worker
 * 代理；该 API 自己已经在 Cloudflare + Vercel CDN 之后）。`realIP` 只能走 query
 * 参数（响应头允许的请求头里没有 X-Real-IP），所以这里按专辑 id 稳定挑池里的一个
 * IP，只有失败才换下一个——避免把 API 的 CDN 缓存打散，也无谓地踩风控。
 *
 * 歌词头里的「作词 : 某人」这类信息只当候选收上来，不做判断：
 * 是否采用、对应哪个职位，由维基人在 `CreditReviewDialog` 里逐曲逐行决定。
 * 未识别的职位一旦被采用，一律写成 `custom-<原文标签>`（项目既有的自定义职位写法）。
 *
 * 职位别名表、中文/英文并排写法的裁剪、曲名与版本特性的规则都在
 * `importSource/lyricCredits.ts` 与 `importSource/titles.ts`，与 QQ 音乐共用。
 */
const NETEASE_API = "https://ncmapi.sakarin724.top";

/** 真实大陆运营商出口 IP，只用于 `realIP` 参数 */
const REAL_IP_POOL = [
    "116.25.146.177",
    "223.104.3.1",
    "117.136.79.20",
    "1.180.24.61",
    "183.232.51.7",
    "120.196.145.3",
];

/** 导入后写进「链接」字段的专辑页（与用户粘贴的形态无关） */
const ALBUM_PAGE = "https://music.163.com/#/album?id=";

/** 单曲页：确认窗口里让每首曲目都能跳去网易云核对 */
const SONG_PAGE = "https://music.163.com/#/song?id=";

/** 歌词请求的并发数（整张专辑可能 20 首以上） */
const LYRIC_CONCURRENCY = 6;

interface NeteaseAlbum {
    id: number;
    name: string;
    type: string;
    subType: string;
    company: string;
    description: string;
    briefDesc: string;
    publishTime: number;
    picUrl: string;
    size: number;
    /** 别名，网页上以 `专辑名 (别名)` 的括号形式显示 */
    alias?: string[];
}

interface NeteaseSong {
    id: number;
    name: string;
    no: number;
    cd: string;
    dt: number;
    ar: { id: number; name: string }[];
    /** 别名 */
    alia?: string[];
    /** 翻译名，网页上曲名后的括号优先显示它 */
    tns?: string[];
}

interface AlbumData {
    album: NeteaseAlbum;
    songs: NeteaseSong[];
}

interface LyricData {
    lrc: string;
    yrc: string;
}

/** 不可重试的错误（例如专辑确实不存在） */
class FatalImportError extends Error {}

export class Netease implements ImportSource {
    name = "网易云音乐";
    // 覆盖 /album/123、/#/album?id=123、/m/album?id=123、y.music.163.com/m/... 以及尾巴参数
    match = /^https?:\/\/(?:y\.)?music\.163\.com\/(?:#\/|m\/)?album(?:\/|\?id=)(\d+)/i;
    warning = warningTemplate3rdPartyWiki("网易云音乐");
    options = [
        { id: "trackList", text: "曲目列表", default: true },
        { id: "credits", text: "曲目艺术家", default: true },
        { id: "titleIntro", text: "标题与简介", default: true },
        { id: "splitTitle", text: "曲名/专辑名别名放入注释", default: true },
        { id: "lyricCredits", text: "歌词里的词曲信息（导入前会逐曲要你确认）", default: true },
        { id: "length", text: "播放时长", default: true },
        { id: "releaseDate", text: "发售日期", default: true },
        { id: "alias", text: "别名", default: true },
        { id: "links", text: "条目链接", default: true },
        { id: "cover", text: "封面图", default: true },
        { id: "formatType", text: "版本特性", default: false },
    ];

    private albumId = "";
    private albumInfo: Promise<AlbumData> | null = null;
    /** 歌词拉取过程中的提示（在 apply 末尾一次性抛给用户） */
    private lyricWarnings: string[] = [];

    async load(url: string): Promise<string> {
        const id = this.match.exec(url)![1];
        this.albumId = id;
        this.lyricWarnings = [];
        this.albumInfo = fetchAlbum(id);
        return (await this.albumInfo).album.name;
    }

    /**
     * 拉取每首曲目的歌词、把歌词头解析成候选职员行，交给确认窗口。
     * 专辑本身没取到时不在这里报错（apply 会统一报），直接返回 null。
     */
    async review(opts: { [key: string]: any }): Promise<CreditReviewData | null> {
        // 歌词头职员只由自己的开关控制，不依赖是否导入来源提供的曲目艺术家。
        if (!opts.lyricCredits || !this.albumInfo) return null;

        let data: AlbumData;
        try {
            data = await this.albumInfo;
        } catch {
            return null;
        }
        if (!data.songs.length) return null;

        const ip = pickIp(this.albumId, 0);
        const tracks: CreditReviewTrack[] = [];
        let failed = 0;

        for (let i = 0; i < data.songs.length; i += LYRIC_CONCURRENCY) {
            const chunk = data.songs.slice(i, i + LYRIC_CONCURRENCY);
            const results = await Promise.all(chunk.map(async (song) => {
                try {
                    const lyric = await fetchLyric(song.id, ip);
                    if (lyric === null) {
                        return {
                            song,
                            lines: [] as CreditLineCandidate[],
                            lyric: "",
                            failed: false,
                        };
                    }
                    return {
                        song,
                        lines: parseLyricCredits(lyric),
                        lyric: plainLyric(lyric),
                        failed: false,
                    };
                } catch {
                    return { song, lines: [] as CreditLineCandidate[], lyric: "", failed: true };
                }
            }));

            for (const result of results) {
                if (result.failed) failed++;
                // 解析不出职位的曲目也交上去：窗口里能看歌词、能手动补行
                tracks.push({
                    songId: result.song.id,
                    title: result.song.name.trim(),
                    lines: mergeCandidates(result.lines),
                    lyric: result.lyric,
                    url: `${SONG_PAGE}${result.song.id}`,
                });
            }
        }

        if (failed > 0) {
            this.lyricWarnings.push(`${failed} 首曲目的歌词获取失败，这些曲目没有提供词曲信息`);
        }
        // 一行都没有、歌词也读不到时，没必要拿空窗口拦人
        return tracks.some((track) => track.lines.length > 0 || track.lyric)
            ? { tracks, sourceName: this.name }
            : null;
    }

    async apply(opts: { [key: string]: any }, editor: AutoEditor): Promise<void> {
        let data: AlbumData;
        try {
            data = await this.albumInfo!;
        } catch (e) {
            editor.pushWarning(`导入失败：${messageOf(e)}`);
            editor.done();
            return;
        }

        const decisions = (opts.creditReview ?? []) as CreditReviewDecision[];
        const lyricCredits = new Map(decisions.map((d) => [d.songId, d.credits]));
        const titleEdits = new Map(
            decisions.flatMap((decision) =>
                decision.titleEdit ? [[decision.songId, decision.titleEdit] as const] : []
            )
        );
        const discs = buildDiscs(
            data.songs,
            lyricCredits,
            {
                alias: !!opts.alias,
                splitTitle: !!opts.splitTitle,
                artists: !!opts.credits,
                includeDuration: !!opts.length,
            },
            titleEdits
        );
        const includeCredits = !!opts.credits || !!opts.lyricCredits;

        if (opts.trackList || includeCredits) {
            const company = data.album.company?.trim();
            const credits: Credits = opts.credits && company ? { 厂牌: [quoteLabel(company)] } : {};
            if (discs.length === 0) {
                editor.pushWarning("这个专辑里没有曲目");
            } else {
                // `import` 风格按 credits 原顺序逐曲写「职位：人名」，不会像默认风格那样
                // 按人名反向聚合再排序——窗口里的行序、预览、落盘文本三者才能一致
                editor.setTrackInfo({ credits, discs }, 'import', {
                    tracks: !!opts.trackList,
                    credits: includeCredits,
                });
            }
        }

        if (opts.length) {
            const discSeconds = discSecondsOf(discs);
            const total = discSeconds.reduce<number>((sum, s) => sum + (s ?? 0), 0);
            applyDurationField(editor, discSeconds, total);
        }

        const albumTitle = opts.splitTitle ? albumBilingual(data.album.name) : null;

        if (opts.titleIntro) {
            editor.editTitleIntro(
                albumTitle?.zh ?? data.album.name,
                cleanIntro(data.album.description || data.album.briefDesc || "")
            );
        }

        if (opts.alias) {
            // 中英并列时，英文原名并进别名，不丢信息
            const aliases = Array.from(new Set([
                ...albumAliases(data.album),
                ...(albumTitle ? [albumTitle.en] : []),
            ]));
            if (aliases.length > 0) {
                // `|别名={` 是列表字段，每一项写成 `[值]`
                editor.setInfoBoxField("别名", aliases.map((a): [string, string] => ["", a]));
            }
        }

        if (opts.releaseDate) {
            const date = beijingDate(data.album.publishTime);
            if (date) editor.setInfoBoxField("发售日期", date);
        }

        if (opts.formatType) {
            const format = TYPE2FORMAT[(data.album.type ?? "").trim().toLowerCase()];
            if (format) editor.setInfoBoxField("版本特性", format);
        }

        if (opts.links) {
            editor.setInfoBoxField("链接", [[this.name, `${ALBUM_PAGE}${data.album.id}`]]);
        }

        if (opts.cover && data.album.picUrl) {
            try {
                await editor.setCover(`${data.album.picUrl}?param=2000y2000`);
            } catch (e) {
                editor.pushWarning(`封面导入失败：${messageOf(e)}`);
            }
        }

        for (const warning of this.lyricWarnings) {
            editor.pushWarning(warning);
        }

        editor.done();
    }
}

/** 专辑详情：`realIP` 按专辑 id 稳定取，失败时换池里的下一个，最多 3 次 */
async function fetchAlbum(id: string): Promise<AlbumData> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
        const ip = pickIp(id, attempt);
        try {
            const res = await fetch(`${NETEASE_API}/album?id=${id}&realIP=${ip}`, { mode: "cors" });
            const text = await res.text();

            let json: any = null;
            try {
                json = JSON.parse(text);
            } catch {
                // 不是 JSON：多半是 API 挂了或者返回了网关错误页
            }

            if (res.status === 404 || json?.code === 404) {
                throw new FatalImportError("专辑不存在或已下架");
            }
            if (!res.ok || json === null || json.code !== 200 || !json.album || !Array.isArray(json.songs)) {
                lastError = new Error(json?.msg ?? `HTTP ${res.status}`);
                continue;
            }

            return { album: json.album as NeteaseAlbum, songs: json.songs as NeteaseSong[] };
        } catch (e) {
            if (e instanceof FatalImportError) throw e;
            lastError = e instanceof Error ? e : new Error(String(e));
        }
    }

    throw lastError ?? new Error("接口没有返回可用的专辑数据");
}

/** 歌词按 songId 缓存（失败不缓存，换一次导入还能再试） */
const lyricCache = new Map<number, Promise<LyricData>>();

/**
 * 取一首曲目的歌词：优先 `yrc.lyric`（部署支持逐字歌词时才有），
 * 退回 `lrc.lyric`。两者都空则返回 null。
 */
async function fetchLyric(songId: number, ip: string): Promise<string | null> {
    let promise = lyricCache.get(songId);
    if (!promise) {
        const created = (async (): Promise<LyricData> => {
            const res = await fetch(
                `${NETEASE_API}/lyric?id=${songId}&lv=-1&kv=-1&tv=-1&realIP=${ip}`,
                { mode: "cors" }
            );
            const text = await res.text();

            let json: any = null;
            try {
                json = JSON.parse(text);
            } catch {
                // 同上：非 JSON 当失败处理
            }
            if (!res.ok || json === null || json.code !== 200) {
                throw new Error(json?.msg ?? `HTTP ${res.status}`);
            }
            return { lrc: json.lrc?.lyric ?? "", yrc: json.yrc?.lyric ?? "" };
        })();
        promise = created;
        lyricCache.set(songId, created);
        created.catch(() => {
            if (lyricCache.get(songId) === created) lyricCache.delete(songId);
        });
    }

    const lyric = await promise;
    // 有 yrc 且能从里面认出歌词头才用 yrc；否则退回 lrc（文本头更干净）
    if (lyric.yrc && parseLyricCredits(lyric.yrc).length > 0) return lyric.yrc;
    return lyric.lrc.trim() ? lyric.lrc : null;
}

/**
 * 网易云网页在名字后用括号补的那个称呼：曲目优先翻译名 `tns`，其次别名 `alia`。
 * 只取网页显示的那一个，名字里本来就带括号的（`XXX (Live)`）不拆。
 */
function songAliasName(song: NeteaseSong): string {
    const name = song.name.trim();
    return (
        [...(song.tns ?? []), ...(song.alia ?? [])]
            .map((s) => s?.trim())
            .find((s): s is string => !!s && s !== name) ?? ""
    );
}

/** 专辑别名（网页上 `专辑名 (别名)` 的括号内容） */
function albumAliases(album: NeteaseAlbum): string[] {
    const name = album.name.trim();
    return Array.from(
        new Set(
            (album.alias ?? [])
                .map((s) => s?.trim())
                .filter((s): s is string => !!s && s !== name)
        )
    );
}

interface AlbumBuildOptions extends TitleOptions {
    artists: boolean;
    includeDuration: boolean;
}

function buildDiscs(
    songs: NeteaseSong[],
    lyricCredits: Map<number, Credits> | undefined,
    opts: AlbumBuildOptions,
    titleEdits?: ReadonlyMap<number, CreditReviewTitleEdit>
): Disc[] {
    const byDisc = new Map<number, NeteaseSong[]>();

    for (const song of songs) {
        const disc = parseInt(String(song.cd ?? "1"), 10) || 1;
        const list = byDisc.get(disc);
        if (list) list.push(song);
        else byDisc.set(disc, [song]);
    }

    return Array.from(byDisc.entries())
        .sort(([a], [b]) => a - b)
        .map(([, list]) => ({
            tracks: [...list]
                .sort((a, b) => (a.no ?? 0) - (b.no ?? 0))
                .map((song) => {
                    const credits: Credits = {};
                    const artists = (song.ar ?? []).map((a) => a.name).filter(Boolean);
                    if (opts.artists && artists.length > 0) credits["艺术家"] = artists;
                    Object.assign(credits, lyricCredits?.get(song.id) ?? {});

                    const sourceTitle = trackTitleOf(song.name, songAliasName(song), opts);
                    const edit = titleEdits?.get(song.id);
                    const titleInfo = edit
                        ? { title: edit.primary.trim() || sourceTitle.title, comment: edit.secondary.trim() }
                        : sourceTitle;
                    return {
                        ...titleInfo,
                        ...(opts.includeDuration && song.dt > 0 ? { duration: song.dt / 1000 } : {}),
                        credits,
                    };
                }),
        }));
}

/** 同一专辑固定同一个 IP（命中 API 自己的 CDN 缓存），重试才往后挪 */
function pickIp(seed: string, offset: number): string {
    const n = parseInt(seed.replace(/\D/g, ""), 10) || 0;
    return REAL_IP_POOL[(n + offset) % REAL_IP_POOL.length];
}

/** `publishTime` 是北京时间零点的毫秒值，必须按 UTC+8 取日期 */
function beijingDate(ms: number): string {
    if (!ms || ms <= 0) return "";
    return new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
}

function messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}