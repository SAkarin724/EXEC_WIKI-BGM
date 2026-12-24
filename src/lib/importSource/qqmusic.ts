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
import { applyDurationField, discSecondsOf } from "./common";
import { mergeCandidates, parseLyricCredits, plainLyric, splitCreditBlock } from "./lyricCredits";
import { albumBilingual, cleanIntro, quoteLabel, TYPE2FORMAT, trackTitleOf, type TitleOptions } from "./titles";

/**
 * QQ 音乐专辑导入。
 *
 * 走自建的 Vercel 部署（`qqmusicapi.sakarin724.top`，源项目 l-1124/QQMusicApi 的
 * FastAPI 端口），浏览器直连——和接网易云 ncmapi 时同一套形态。该部署的入口对 Vercel
 * 默认注入 `cors_allow_origins: ["*"]`，所以这里不需要任何代理。三条接口（专辑详情、
 * 曲目表、歌词）都是匿名的：Web 层路由是 `AuthPolicy.NONE`，SDK 侧也没有
 * `require_login`，不带任何 Cookie 也能拿到数据。
 *
 * 唯一走部署而不是直连图床的是封面：腾讯的封面 CDN（`y.gtimg.cn`）不发
 * `Access-Control-Allow-Origin`，浏览器拿不到图片字节（`setCover` 要的是字节而不是
 * `<img>` 显示），只能由部署的 `/img?url=` 代取。图床挂了只影响封面这一项。
 *
 * 制作人员有两个来源，都只当候选收上来，是否采用、对应哪个职位，由维基人在
 * `CreditReviewDialog` 里逐行决定：
 *
 * 1. 专辑简介（`desc`）里的整段制作人员清单 —— 作为窗口的第一节「专辑」，确认后写入
 *    条目级 credits。简介里剩下的正文才写进条目的简介字段。
 * 2. 每首曲目的歌词头（`/song/<mid>/lyric` 的 `lyric`）。有歌词的曲目是带时间戳的
 *    LRC；Instrumental 曲目直接返回一段没有时间戳的纯文本 credits 块，首行是
 *    「曲名（Instrumental）」，`乐器独奏 Solo：` 这类空人名的分组标签后面才是乐器行。
 *
 * 粘贴的链接可以是专辑页（`/albumDetail/<id|mid>`、`?albummid=`、`?albumId=`），也可以是
 * 移动端分享短链（`c*.y.qq.com/base/fcgi-bin/u?__=…`）。短链要先跟一次 302 才知道指向
 * 哪张专辑，而浏览器读不到 `Location`，所以由部署的 `/share?url=` 还原。分享出来的是单曲
 * 链接时不支持导入（和网易云一致）。
 *
 * 职位别名表与曲名规则在 `importSource/lyricCredits.ts` 与 `importSource/titles.ts`
 * （与网易云共用）。
 */
/**
 * 专辑链接：`/albumDetail/<id|mid>`、老版 `/n/yqq/album/<mid>.html`，
 * 以及移动端分享页的 `?albummid=` / `?albumId=` / `?album_id=`。
 * 纯数字是专辑 ID（API 对十进制串走 `albumId`），其余是 MID。
 */
const RE_ALBUM_URL =
    /^https?:\/\/(?:i\d*\.)?y\.qq\.com\/.*?(?:album(?:Detail)?\/|[?&#]album(?:mid|_?id)=)([0-9A-Za-z]{6,})/i;

/** 移动端分享短链：`c[数字].y.qq.com/base/fcgi-bin/u?__=<code>`，跳转目标只能由服务端跟出来 */
const RE_SHARE_URL = /^https?:\/\/(?:c\d*\.)?y\.qq\.com\/base\/fcgi-bin\/u[?]/i;

const QQMUSIC_API = "https://qqmusicapi.sakarin724.top";

/** 导入后写进「链接」字段的专辑页（与用户粘贴的形态无关） */
const ALBUM_PAGE = "https://y.qq.com/n/ryqq_v2/albumDetail/";

/** 单曲页：确认窗口里让每首曲目都能跳去 QQ 音乐核对 */
const SONG_PAGE = "https://y.qq.com/n/ryqq_v2/songDetail/";

/** 确认窗口里「专辑简介里的制作人员」那一节用的 songId（真曲目的 id 都是正数） */
const ALBUM_SECTION_ID = 0;

/** 歌词请求的并发数（整张专辑可能 20 首以上） */
const LYRIC_CONCURRENCY = 4;

/** 单请求上限：线上部署冷启动就能耗掉十几秒，个别请求会一直不回 */
const REQUEST_TIMEOUT_MS = 30000;

/** 分享短链解析上限：服务端自己最多花 20s 跟跳转，留足余量再判定超时 */
const SHARE_TIMEOUT_MS = 45000;

/** 曲目表首页的请求条数；上游会截到自己上限，实际返回条数就是分页步长 */
const SONGS_PAGE_SIZE = 100;

/** 曲目表最多翻多少页（防止上游 total_num 异常时死循环） */
const SONGS_MAX_PAGES = 20;

/** QQ 音乐的歌词头比网易云多几行前缀，且 Instrumental 曲目整段没有时间戳 */
const QQ_HEAD = { plainText: true, leadingNoiseLines: 2, skipEmptyRoles: true } as const;

const QQ_WARNING = `
QQ 音乐上的制作人员由平台与词曲作者/用户提交，可能有错漏，也可能与实体小册子不一致。
建议优先采用官方（小册子/官网/官方商店页面）信息；导入后请在确认窗口里逐条核对。
`.trim().split("\n").join("<br />");

interface QQAlbum {
    id: number;
    mid: string;
    name: string;
    title: string;
    /** 副标题 / 翻译名，写进「别名」 */
    subtitle: string;
    time_public: string;
    pmid: string;
    /** 专辑简介。很多专辑整段就是制作人员清单 */
    desc: string;
    /** 专辑类型描述（`录音室专辑` / `EP` / `单曲` …），映射见 `TYPE2FORMAT` */
    album_type: string;
}

interface QQSinger {
    id: number;
    mid: string;
    name: string;
}

interface QQSong {
    id: number;
    mid: string;
    name: string;
    /** 展示标题；变体曲目（`(Instrumental)`）只在这里带后缀 */
    title: string;
    subtitle: string;
    singer: QQSinger[];
    /** 时长（秒） */
    interval: number;
    /** 碟号，0 表示单碟 */
    index_cd: number;
    /** 专辑内曲序，**接口返回的顺序不是曲序**，必须按它排 */
    index_album: number;
}

interface AlbumData {
    album: QQAlbum;
    company: string;
    songs: QQSong[];
    /** 上游报的总曲目数，用来判断曲目表是不是取全了 */
    totalSongs: number;
}

/** 不可重试的错误（例如专辑确实不存在） */
class FatalImportError extends Error {}

export class QQMusic implements ImportSource {
    name = "QQ 音乐";
    // 覆盖 y.qq.com/n/ryqq_v2/albumDetail/<id|mid>、/n/ryqq/albumDetail/<mid>、
    // /n/yqq/album/<mid>.html、/#/albumDetail/<mid>、i*.y.qq.com/...album.html?albummid=<mid>
    // 或 ?albumId=<id>，以及 c*.y.qq.com/base/fcgi-bin/u?__=<code> 这样的分享短链
    match =
        /^https?:\/\/(?:(?:i\d*\.)?y\.qq\.com\/.*?(?:album(?:Detail)?\/|[?&#]album(?:mid|_?id)=)[0-9A-Za-z]{6,}|(?:c\d*\.)?y\.qq\.com\/base\/fcgi-bin\/u[?])/i;
    warning = QQ_WARNING;
    options = [
        { id: "trackList", text: "曲目列表", default: true },
        { id: "credits", text: "曲目艺术家", default: true },
        { id: "titleIntro", text: "标题与简介", default: true },
        { id: "splitTitle", text: "曲名/专辑名别名放入注释", default: true },
        { id: "lyricCredits", text: "歌词与专辑简介里的制作人员（导入前会逐项要你确认）", default: true },
        { id: "length", text: "播放时长", default: true },
        { id: "releaseDate", text: "发售日期", default: true },
        { id: "alias", text: "别名", default: true },
        { id: "links", text: "条目链接", default: true },
        { id: "cover", text: "封面图", default: true },
        { id: "formatType", text: "版本特性", default: false },
    ];

    private albumValue = "";
    private albumInfo: Promise<AlbumData> | null = null;
    /** 歌词/曲目表拉取过程中的提示（在 apply 末尾一次性抛给用户） */
    private warnings: string[] = [];

    async load(url: string): Promise<string> {
        this.warnings = [];
        // 分享短链要先跟一次跳转才知道是哪张专辑，所以整个「定标识 → 抓数据」挂在同一个
        // promise 上：`review` / `apply` 都等它，用户不会看到半成品状态
        this.albumInfo = (async () => {
            this.albumValue = await resolveAlbumValue(url);
            const data = await fetchAlbum(this.albumValue);
            if (data.songs.length < data.totalSongs) {
                this.warnings.push(`曲目表可能不完整（取到 ${data.songs.length}/${data.totalSongs} 首）`);
            }
            return data;
        })();
        const data = await this.albumInfo;
        return data.album.name || this.albumValue;
    }

    /**
     * 拉取每首曲目的歌词、连同专辑简介里的制作人员，一起解析成候选职员行交给确认窗口。
     * 专辑本身没取到时不在这里报错（apply 会统一报），直接返回 null。
     */
    async review(opts: { [key: string]: any }): Promise<CreditReviewData | null> {
        // 歌词与简介职员只由自己的开关控制，不依赖是否导入来源提供的曲目艺术家。
        if (!opts.lyricCredits || !this.albumInfo) return null;

        let data: AlbumData;
        try {
            data = await this.albumInfo;
        } catch {
            return null;
        }

        const tracks: CreditReviewTrack[] = [];
        const albumMid = data.album.mid || this.albumValue;

        // 专辑简介里的制作人员：单独一节，写进条目级 credits
        const desc = data.album.desc ?? "";
        const { creditText } = splitCreditBlock(desc);
        const albumLines = parseLyricCredits(creditText, { plainText: true, skipEmptyRoles: true });
        if (albumLines.length > 0) {
            tracks.push({
                songId: ALBUM_SECTION_ID,
                kind: 'album',
                title: data.album.name || "专辑",
                lines: mergeCandidates(albumLines),
                lyric: plainLyric(desc),
                url: `${ALBUM_PAGE}${albumMid}`,
            });
        }

        let failed = 0;
        for (let i = 0; i < data.songs.length; i += LYRIC_CONCURRENCY) {
            const chunk = data.songs.slice(i, i + LYRIC_CONCURRENCY);
            const results = await Promise.all(chunk.map(async (song) => {
                try {
                    const lyric = await fetchLyric(song.mid);
                    return { song, lyric, lines: parseLyricCredits(lyric, QQ_HEAD), failed: false };
                } catch {
                    return { song, lyric: "", lines: [] as CreditLineCandidate[], failed: true };
                }
            }));

            for (const result of results) {
                if (result.failed) failed++;
                // 解析不出职位的曲目也交上去：窗口里能看歌词、能手动补行
                tracks.push({
                    songId: result.song.id,
                    title: (result.song.title || result.song.name).trim(),
                    lines: mergeCandidates(result.lines),
                    lyric: plainLyric(result.lyric),
                    url: `${SONG_PAGE}${result.song.mid}`,
                });
            }
        }

        if (failed > 0) {
            this.warnings.push(`${failed} 首曲目的歌词获取失败，这些曲目没有提供词曲信息`);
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
        const albumDecision = decisions.find((d) => d.songId === ALBUM_SECTION_ID);
        const albumCredits = albumDecision?.credits ?? {};
        const lyricCredits = new Map(
            decisions
                .filter((d) => d.songId !== ALBUM_SECTION_ID)
                .map((d) => [d.songId, d.credits])
        );

        const albumName = (data.album.name || data.album.title || "").trim();
        const albumMid = data.album.mid || this.albumValue;
        const titleEdits = new Map(
            decisions.flatMap((decision) =>
                decision.titleEdit ? [[decision.songId, decision.titleEdit] as const] : []
            )
        );
        const discs = buildDiscs(data.songs, lyricCredits, titleEdits, {
            alias: !!opts.alias,
            splitTitle: !!opts.splitTitle,
            artists: !!opts.credits,
            includeDuration: !!opts.length,
        });
        const includeCredits = !!opts.credits || !!opts.lyricCredits;

        if (opts.trackList || includeCredits) {
            const company = data.company.trim();
            const credits: Credits = {
                ...(opts.credits && company ? { 厂牌: [quoteLabel(company)] } : {}),
                ...albumCredits,
            };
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

        const albumTitle = opts.splitTitle ? albumBilingual(albumName) : null;
        const titleEdit = albumDecision?.titleEdit;

        if (opts.titleIntro) {
            // 制作人员清单已经进了确认窗口，写简介时只留正文
            const { prose } = splitCreditBlock(data.album.desc ?? "");
            const title = titleEdit
                ? titleEdit.primary.trim() || albumTitle?.zh || albumName
                : albumTitle?.zh ?? albumName;
            editor.editTitleIntro(title, cleanIntro(prose));
        }

        if (opts.alias) {
            const editedSubtitle = titleEdit?.secondary.trim() ?? "";
            const aliases = Array.from(new Set([
                ...albumAliases(data.album),
                ...(titleEdit
                    ? editedSubtitle ? [editedSubtitle] : []
                    : albumTitle ? [albumTitle.en] : []),
            ]));
            if (aliases.length > 0) {
                // `|别名={` 是列表字段，每一项写成 `[值]`
                editor.setInfoBoxField("别名", aliases.map((a): [string, string] => ["", a]));
            }
        }

        if (opts.releaseDate) {
            const date = (data.album.time_public ?? "").trim().slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(date)) editor.setInfoBoxField("发售日期", date);
        }

        if (opts.formatType) {
            const format = TYPE2FORMAT[(data.album.album_type ?? "").trim().toLowerCase()];
            if (format) editor.setInfoBoxField("版本特性", format);
        }

        if (opts.links) {
            editor.setInfoBoxField("链接", [[this.name, `${ALBUM_PAGE}${albumMid}`]]);
        }

        if (opts.cover && albumMid) {
            try {
                await editor.setCover(coverImageUrl(albumMid));
            } catch (e) {
                editor.pushWarning(`封面导入失败：${messageOf(e)}`);
            }
        }

        for (const warning of this.warnings) {
            editor.pushWarning(warning);
        }

        editor.done();
    }
}

/**
 * 用户粘贴的链接 -> 可查询的专辑标识（数字 ID 或 MID）。
 *
 * 专辑页链接本地就能认出标识；移动端分享短链（`c*.y.qq.com/base/fcgi-bin/u?__=…`）必须
 * 跟一次 302 才知道指向哪张专辑，而浏览器读不到 `Location`（`redirect: "manual"` 是 opaque
 * 响应、自动跟随又要求最终页带 CORS 头），所以交给部署的 `/share` 还原。
 */
async function resolveAlbumValue(url: string): Promise<string> {
    const direct = RE_ALBUM_URL.exec(url);
    if (direct) return direct[1];

    if (!RE_SHARE_URL.test(url)) throw new FatalImportError("没能从链接里认出专辑");

    const target = await fetchWithRetry(() => getJSON(`/share?url=${encodeURIComponent(url)}`, SHARE_TIMEOUT_MS));
    if (target?.type === "album") {
        const value = target.album_mid || target.album_id;
        if (value) return value;
    }
    if (target?.type === "song") {
        throw new FatalImportError("这是单曲分享链接，暂不支持导入，请粘贴专辑链接");
    }
    throw new FatalImportError("这个分享链接没有指向专辑");
}

/** 专辑详情 + 曲目表（并发取，曲目表按 `index_album` 排好） */
async function fetchAlbum(value: string): Promise<AlbumData> {
    const [detail, songs] = await Promise.all([fetchDetail(value), fetchSongs(value)]);
    const albumMid = detail.album.mid || value;

    return {
        album: { ...detail.album, mid: albumMid },
        company: detail.company?.name ?? "",
        songs: [...songs.list].sort((a, b) => (a.index_album ?? 0) - (b.index_album ?? 0)),
        totalSongs: songs.total,
    };
}

async function fetchDetail(value: string): Promise<{ album: QQAlbum; company?: { name?: string } }> {
    const data = await fetchWithRetry(() => getJSON(`/album/${encodeURIComponent(value)}/detail`));
    if (!data?.album?.mid && !data?.album?.id) throw new FatalImportError("专辑不存在或链接有误");
    return data as { album: QQAlbum; company?: { name?: string } };
}

/**
 * 曲目表：首页拿 `SONGS_PAGE_SIZE` 条，剩下的按实际返回条数当步长继续翻。
 *
 * 上游会把自己的上限套在 `num` 上（返回条数少于请求条数），拿请求值当步长会漏歌；
 * 按 `total_num` 与控制页数兜底，按 id 去重。
 */
async function fetchSongs(value: string): Promise<{ list: QQSong[]; total: number }> {
    const path = `/album/${encodeURIComponent(value)}/songs`;
    const first = await fetchWithRetry(() => getJSON(`${path}?num=${SONGS_PAGE_SIZE}&page=1`));

    const total = first?.total_num ?? 0;
    const list: QQSong[] = [...(first?.song_list ?? [])];
    const seen = new Set(list.map((song) => song.id));

    const step = list.length || SONGS_PAGE_SIZE;
    const pages = Math.min(SONGS_MAX_PAGES, Math.ceil(total / step));

    for (let page = 2; page <= pages; page++) {
        const chunk = await fetchWithRetry(() => getJSON(`${path}?num=${step}&page=${page}`));
        for (const song of (chunk?.song_list ?? []) as QQSong[]) {
            if (seen.has(song.id)) continue;
            seen.add(song.id);
            list.push(song);
        }
    }

    return { list, total: Math.max(total, list.length) };
}

async function getJSON(path: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<any> {
    let res: Response;
    try {
        res = await fetch(`${QQMUSIC_API}${path}`, {
            mode: "cors",
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (e) {
        // 超时被 AbortSignal 打断时浏览器只给一句英文，换成人话再往上抛
        throw e instanceof Error && e.name === "TimeoutError" ? new Error("接口请求超时") : e;
    }
    const text = await res.text();

    let json: any = null;
    try {
        json = JSON.parse(text);
    } catch {
        // 不是 JSON：多半是 API 挂了或者返回了网关错误页
    }

    // 标准响应：`{ code: 0, msg, data }`，成功码是 0（不是网易云的 200）
    if (res.status === 404 && path.startsWith("/share")) {
        // 部署还没更新到带 /share 的版本时，别把它说成「专辑不存在」
        throw new FatalImportError("分享链接需要新版 API 部署（/share），请先更新后端");
    }
    if (res.status === 404 || res.status === 422 || json?.code === 404) {
        throw new FatalImportError("专辑不存在或链接有误");
    }
    if (!res.ok || json === null || json.code !== 0) {
        throw new Error(json?.msg ?? `HTTP ${res.status}`);
    }
    return json.data;
}

/** 只对「可能是一过性」的失败重试一次：线上部署冷启动与偶发超时都走这里 */
async function fetchWithRetry<T>(task: () => Promise<T>): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            return await task();
        } catch (e) {
            if (e instanceof FatalImportError) throw e;
            lastError = e instanceof Error ? e : new Error(String(e));
        }
    }

    throw lastError ?? new Error("接口没有返回可用的数据");
}

/** 歌词按 songId 缓存（失败不缓存，换一次导入还能再试） */
const lyricCache = new Map<string, Promise<string>>();

/** 取一首曲目的歌词；Instrumental 曲目返回的是没有时间戳的纯文本 credits 块 */
function fetchLyric(mid: string): Promise<string> {
    let promise = lyricCache.get(mid);
    if (!promise) {
        const created = fetchWithRetry(async () => {
            const data = await getJSON(`/song/${encodeURIComponent(mid)}/lyric`);
            return typeof data?.lyric === "string" ? data.lyric : "";
        });
        promise = created;
        lyricCache.set(mid, created);
        created.catch(() => {
            if (lyricCache.get(mid) === created) lyricCache.delete(mid);
        });
    }
    return promise;
}

interface AlbumBuildOptions extends TitleOptions {
    artists: boolean;
    includeDuration: boolean;
}

function buildDiscs(
    songs: QQSong[],
    lyricCredits: Map<number, Credits>,
    titleEdits: ReadonlyMap<number, CreditReviewTitleEdit> | undefined,
    opts: AlbumBuildOptions
): Disc[] {
    const byDisc = new Map<number, QQSong[]>();

    for (const song of songs) {
        const disc = song.index_cd > 0 ? song.index_cd : 1;
        const list = byDisc.get(disc);
        if (list) list.push(song);
        else byDisc.set(disc, [song]);
    }

    return Array.from(byDisc.entries())
        .sort(([a], [b]) => a - b)
        .map(([, list]) => ({
            tracks: [...list]
                .sort((a, b) => (a.index_album ?? 0) - (b.index_album ?? 0))
                .map((song) => {
                    const credits: Credits = {};
                    const artists = (song.singer ?? [])
                        .map((singer) => singer.name?.trim())
                        .filter((name): name is string => !!name);
                    if (opts.artists && artists.length > 0) credits["艺术家"] = artists;
                    Object.assign(credits, lyricCredits.get(song.id) ?? {});

                    const sourceTitle = trackTitleOf(song.title || song.name, song.subtitle ?? "", opts);
                    const edit = titleEdits?.get(song.id);
                    const titleInfo = edit
                        ? { title: edit.primary.trim() || sourceTitle.title, comment: edit.secondary.trim() }
                        : sourceTitle;
                    return {
                        ...titleInfo,
                        ...(opts.includeDuration && song.interval > 0 ? { duration: song.interval } : {}),
                        credits,
                    };
                }),
        }));
}

/** 专辑别名：QQ 的副标题 / 翻译名 */
function albumAliases(album: QQAlbum): string[] {
    const name = (album.name ?? "").trim();
    const subtitle = (album.subtitle ?? "").trim();
    return subtitle && subtitle !== name ? [subtitle] : [];
}

/**
 * 封面：与 API 的 `Album.cover_url` 同一规则，但经部署的 `/img` 代取。
 *
 * 图床 `y.gtimg.cn` 不发 CORS 头，浏览器直连拿不到字节；`/img` 只放行腾讯封面的
 * 那几个域名，并且只做「取回来原样返回」这一件事。
 */
function coverImageUrl(mid: string): string {
    const source = `https://y.gtimg.cn/music/photo_new/T002R1500x1500M000${mid}.jpg`;
    return `${QQMUSIC_API}/img?url=${encodeURIComponent(source)}`;
}

function messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}