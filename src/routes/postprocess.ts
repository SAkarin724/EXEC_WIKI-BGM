/**
 * The ugly: the part of parsing that needs to be resolved at semantic level.
 */
import { type RawRelease, RawTrack, type CreditField } from './lang-rkgk';
import { queryNameOrAliasBulk, type Staff } from '$lib/db';
import { type ResolvedRelaMap } from './disambiguation';
import { parsePart } from '$lib/bangumiUtils';
import { beginQuotedCreatorNames, isQuotedCreatorName, markQuotedCreatorName } from './nameQuoting';
import {
	creatorUnitNames,
	endsWithJoinerFragment,
	hasArtistJoinerSyntax,
	isJoinerFragment,
	matchCreatorUnits,
	resolveArtistUnits,
	resolvePlainStarring,
	shouldJoinStarring,
	startsWithJoinerFragment
} from './artistJoiner';
import { STARRING_WORD, starringCvNames } from './starringCredit';
import {
	circleHeadNames,
	isAtCircleFragment,
	normalizeAtCircleCredit,
	splitCircleCredit
} from './circleCredit';
import {
	groupMemberNames,
	isStandaloneMemberParen,
	renderGroupMembers,
	splitGroupMembers
} from './groupCredit';
import { type CreditRef, type TrackCreatorOrder, sortByCreditOrder } from './creditOrder';

export enum Role {
    undef = "",
    V = "艺术家",
    L = "作词",
    C = "作曲",
    A = "编曲",
    I = "插图",
    RL = "厂牌",
    S = "脚本",
    PD = "制作人",
    PL = "出版方",
    RC = "录音",
    O = "原作",
    FV = "声乐",
    IT = "乐器",
    MX = "混音",
    MA = "母带制作",
    DS = "设计",
    FT = "客串",
    CS = "和声",
    CR = "合唱",
    NA = "念白/旁白",
    VE = "人声编辑",
    VD = "人声指导",
    SD = "音响监督",
}

// NOTE: This should be kept in sync with `grammar.js` in the tree-sitter-rkgk repo.
//       Execute 'tree-sitter generate' then build 'tree-sitter build --wasm'
//       Move wasm file to 'static/tree-sitter-rkgk.wasm' to update roles
export const ROLE_MAP: { [name: string]: Role[] } = {
    'music': [Role.C, Role.A],
    'composition': [Role.C],
    'composer': [Role.C],
    'compose': [Role.C],
    'composed': [Role.C],
    'composed by': [Role.C],
    'lyrics': [Role.L],
    'lyricist': [Role.L],
    'lyricists': [Role.L],
    'lyric': [Role.L],
    'arrangement': [Role.A],
    'arranger': [Role.A],
    'arrange': [Role.A],
    'arranged': [Role.A],
    'arranged by': [Role.A],
    'vocalist': [Role.V],
    'vocal': [Role.V],
    'vocalists': [Role.V],
    'vocals': [Role.V],
    'performer': [Role.V],
    'featured': [Role.FT],
    'featuring': [Role.FT],
	'guest vocal': [Role.FT],
	'jacket illustration': [Role.I],
    'illustration': [Role.I],
    'illustrator': [Role.I],
    'illust': [Role.I],
    'label': [Role.RL],
    'circle': [Role.RL],
    'producer': [Role.PD],
	'produce by': [Role.PD],
    'produced': [Role.PD],
    'produced by': [Role.PD],
    'recording': [Role.RC],
    'recording studio': [Role.RC],
    'recording studios': [Role.RC],
    'recording engineer': [Role.RC],
    'recording engineers': [Role.RC],
    'recorded': [Role.RC],
    'recorded studio': [Role.RC],
    'recorded studios': [Role.RC],
    'recorded engineer': [Role.RC],
    'recorded engineers': [Role.RC],
    'recorded by': [Role.RC],
    'recorded at': [Role.RC],
    'recorded in': [Role.RC],
    'chorus': [Role.CS],
    'choir': [Role.CR],
    'narrated': [Role.NA],
    'narrater': [Role.NA],
    'narration': [Role.NA],
    'narrations': [Role.NA],
    'storyteller': [Role.NA],
	'vocal edit': [Role.VE],
	'vocal edited': [Role.VE],
	'vocal editor': [Role.VE],
	'vocal edition': [Role.VE],
	'vocal direct': [Role.VD],
	'vocal direction': [Role.VD],
	'vocal director': [Role.VD],
	'sound direct': [Role.SD],
	'sound direction': [Role.SD],
	'sound director': [Role.SD],
    'mixing': [Role.MX],
    'mixing studio': [Role.MX],
    'mixing studios': [Role.MX],
    'mixing engineer': [Role.MX],
    'mixing engineers': [Role.MX],
    'mixed': [Role.MX],
    'mixed studio': [Role.MX],
    'mixed studios': [Role.MX],
    'mixed engineer': [Role.MX],
    'mixed engineers': [Role.MX],
    'mixed by': [Role.MX],
    'mixed at': [Role.MX],
    'mixed in': [Role.MX],
    'mastering': [Role.MA],
    'mastering engineer': [Role.MA],
    'mastering engineers': [Role.MA],
    'mastering studio': [Role.MA],
    'mastering studios': [Role.MA],
    'mastered': [Role.MA],
    'mastered engineer': [Role.MA],
    'mastered engineers': [Role.MA],
    'mastered studio': [Role.MA],
    'mastered studios': [Role.MA],
    'mastered at': [Role.MA],
    'design': [Role.DS],
    'designer': [Role.DS],
    'ボーカル': [Role.V],
    'フューチャリング': [Role.FT],
    'アレンジ': [Role.A],
    'イラスト': [Role.I],
	'ジャケットイラスト': [Role.I],
    'レーベル': [Role.RL],
    'マスタリング': [Role.MA],
	'マスタリングエンジニア': [Role.MA],
	'ミックス': [Role.MX],
	'ミキシングエンジニア': [Role.MX],
	'ボーカルエディット': [Role.VE],
    'デザイン': [Role.DS],
    'オールデザイン': [Role.DS],
    'でざいん': [Role.DS],
    '作詞者': [Role.L],
    '作曲者': [Role.C],
    'プロデューサー': [Role.PD],
    'レコーディングエンジニア': [Role.RC],
    'グラフィックデザイン': [Role.DS],
    'コーラス': [Role.CS],
    'こーらす': [Role.CS],
    'クワイア': [Role.CR],
    'ナレーション': [Role.NA],
    'ナレーター': [Role.NA],
    'ナレータ': [Role.NA],
    'ボイスエディット': [Role.VE],
    'ウォイスエディット': [Role.VE],
    'ヴォイスエディティング': [Role.VE],
    'ボイスエディター': [Role.VE],
    'サウンドディレクト': [Role.SD],
    'サウンドディレクション': [Role.SD],
    'サウンドデレクション': [Role.SD],
    '音響監督': [Role.SD],
    '艺术家': [Role.V],
    '歌唱': [Role.V],
    '歌': [Role.V],
    '作詞作編曲': [Role.L, Role.C, Role.A],
    '作词作编曲': [Role.L, Role.C, Role.A],
    '作詞作曲': [Role.L, Role.C],
    '作词作曲': [Role.L, Role.C],
    '作詞曲': [Role.L, Role.C],
    '作词曲': [Role.L, Role.C],
    '作編曲': [Role.C, Role.A],
    '作编曲': [Role.C, Role.A],
    '作曲': [Role.C],
    '編曲': [Role.A],
    '编曲': [Role.A],
    '作詞': [Role.L],
    '作词': [Role.L],
    '厂牌': [Role.RL],
    '脚本': [Role.S],
    '插图': [Role.I],
    '插画': [Role.I],
    '绘画': [Role.I],
    '制作人': [Role.PD],
    '出版方': [Role.PL],
    '录音': [Role.RC],
	'录音师': [Role.RC],
    '原作': [Role.O],
    '声乐': [Role.FV],
    '和声': [Role.CS],
    '合唱': [Role.CR],
    '念白': [Role.NA],
    '旁白': [Role.NA],
    '乐器': [Role.IT],
    '混音': [Role.MX],
	'混音师': [Role.MX],
    '母带制作': [Role.MA],
    '母带': [Role.MA],
    '设计': [Role.DS],
    '人声编辑': [Role.VE],
    '人声指导': [Role.VD],
    '音响监督': [Role.SD],
    '客串': [Role.FT]
};

export const RE_ROLE_KEYWORD = new RegExp(Object.keys(ROLE_MAP).join('|'), 'i');

// Roles that support the "X-子角色" split syntax (e.g. 乐器-吉他). "设计" and
// "插图" share the same construction rules as "乐器", e.g. 设计-封面 / 插图-内页.
// Keep in sync with `_role_instrument` in grammar.js.
export const PREFIXABLE_ROLES = ['乐器', '设计', '插图', '作曲', '作词', '编曲', '制作人', '声乐', '和声', '合唱', '录音', '混音', '母带制作', '原作', '脚本'] as const;

export interface PostProcessOptions {
	shouldCleanCircleParentheses: boolean;
	allowAllSpaceInCreatorName: boolean;
	shouldAutofillArrangment: boolean;
	useOriginalSplitRolesFormat: boolean;
	/**
	 * 艺术家职位是否启用连接词规则（`feat. / ft / fw / vs / with` 这些艺术家专用写法）。
	 * 关掉后艺术家的连接词写法整条保留；其他职位始终只按 `& / × / +` 这类通用分隔处理。
	 */
	useArtistJoiner?: boolean;
}

class PersonData {
	parts: number[][] = [];
}

interface Credits {
	[roleID: string]: {
		[name: string]: PersonData;
	};
}

/**
 * 解析时的真实插入顺序（roleID -> 名字[]）。
 * 不能依赖 `Object.keys`：`11`、`48` 这类纯数字名字会被 JS 当成整数键，
 * 无论插入顺序如何都会排到对象的最前面。
 */
const CREDIT_ORDER = Symbol('creditOrder');

type CreditsWithOrder = Credits & {
	[CREDIT_ORDER]?: Map<string, string[]>;
};

interface CreditsText { [roleID: string]: string[]; } // { roleID: [name, ...] }

export interface Track {
    title: string;
    comment: string;
    /** 曲目时长（秒）；undefined = 没有写 */
    duration?: number;
    line: number;
}

/**
 * 归一化（全半角 / 大小写）后的包含判断：别名是否已出现在名字里。
 * 单个字符的别名太容易误判（例如 别名「空」、名字「天空」），不参与判断。
 */
export function containsNormalizedName(haystack: string, needle: string): boolean {
	const n = needle.trim();
	if (!n) return false;

	const norm = (s: string) => s.normalize('NFKC').toLowerCase();
	const nh = norm(haystack);
	const nn = norm(n);

	// 单字符只认全等，避免「空」误命中「天空」；完全相等（b / b）仍要算包含
	if (nn.length < 2) return nh === nn;
	return nh.includes(nn);
}

/**
 * 去掉名字末尾已经包含在名字里的别名标注：
 * 「ぐぅせぇguse (ぐぅせぇ)」→「ぐぅせぇguse」。
 * 别名文字仍然留在名字里，bgm 依旧能关联上，所以这个标注是冗余的。
 */
export function stripRedundantAlias(name: string): string {
	const m = name.match(/\s*[（(]([^()（）]*)[)）]\s*$/);
	if (!m || m.index == null) return name;

	const head = name.slice(0, m.index).trim();
	const alias = m[1].trim();
	if (!head || !alias) return name;

	return containsNormalizedName(head, alias) ? head : name;
}

export class Release {
	credits: Credits;
	tracks: Track[][];
	name2character: Map<string, [string, string]>;
	relaMap: Map<string, Staff[]> = new Map();
	useOriginalSplitRolesFormat: boolean = false;
	useArtistJoiner: boolean = true;
	/** 每首曲目 credit 行里的 (role, name) 顺序（Preview / trackCredits 用） */
	trackCreatorOrder: TrackCreatorOrder = new Map();
	/** 全专辑首次出现的 (role, name) 顺序（全局 patchText / epinfo 用） */
	firstAppearanceOrder: CreditRef[] = [];
	constructor(
		credits?: Credits,
		tracks?: Track[][],
		name2character?: Map<string, [string, string]>,
		options?: PostProcessOptions
	) {
		this.credits = credits || {};
		this.tracks = tracks || [];
		this.name2character = name2character || new Map();
		this.useOriginalSplitRolesFormat = options?.useOriginalSplitRolesFormat ?? false;
		this.useArtistJoiner = options?.useArtistJoiner ?? true;
	}
	static async fromRawRelease(raw: RawRelease, options: PostProcessOptions): Promise<Release> {
		function _parseSongCredit(cfs: CreditField[], name2character: Map<string, [string, string]>) {
            return parseSongCredit(cfs,
				name2character,
				options.shouldCleanCircleParentheses,
                options.allowAllSpaceInCreatorName,
			);
		}

		const name2character = new Map<string, [string, string]>();
		// 本次解析的《》引用登记表从空开始（下面的解析全是同步的，整段一次填完）
		beginQuotedCreatorNames();
		const credits = _parseSongCredit(raw.credits, name2character);

		// 记录顺序：全局首次出现（顶层 credit_block 优先），以及每首曲目自己的填写顺序。
		const firstAppearanceOrder: CreditRef[] = [];
		const trackCreatorOrder: TrackCreatorOrder = new Map();
		const seenOrder = new Set<string>();

		const recordFirst = (roleID: string, name: string) => {
			const key = `${roleID}\u0000${name}`;
			if (seenOrder.has(key)) return;
			seenOrder.add(key);
			firstAppearanceOrder.push({ roleID, name });
		};

		const topOrder = (credits as CreditsWithOrder)[CREDIT_ORDER];
		if (topOrder) {
			topOrder.forEach((names, roleID) => names.forEach((name) => recordFirst(roleID, name)));
		} else {
			Object.entries(credits).forEach(([roleID, creators]) => {
				Object.keys(creators).forEach((name) => recordFirst(roleID, name));
			});
		}

		const all_tracks = raw.discs.map((disc, i) => {
			// normalize track titles, then coalesce empty titles
            let trackTitles = disc.tracks.map(t => t.title);
			if (trackTitles.length > 1) {
				trackTitles = normalizeTitles(trackTitles);
			}
			let ct = new RawTrack();
			const compactTracks = [ct];
			disc.tracks.forEach((track, j) => {
				if (ct.title === "") {
					ct.line = track.line;
				}
				ct.title = trackTitles[j];
				ct.comment = track.comment;
				ct.duration = track.duration;
				ct.credits.push(...track.credits);
				if (ct.title) {
			compactTracks.push(ct = new RawTrack());
				}
			});
			if (compactTracks[compactTracks.length - 1].title === "") {
				compactTracks.pop();
			}
			// extract credits
			return compactTracks.map((rt, j) => {
				const trackCredits = _parseSongCredit(rt.credits, name2character);

				// 这首曲目 credit 行里的成员顺序（Preview / trackCredits 按它排序）。
				// 用解析时记录的真实顺序，而不是 Object.keys —— `11` 这类数字名会被重排到最前。
				const refs: CreditRef[] = [];
				const trackOrder = (trackCredits as CreditsWithOrder)[CREDIT_ORDER];
				if (trackOrder) {
					trackOrder.forEach((names, roleID) => {
						names.forEach((name) => {
							refs.push({ roleID, name });
							recordFirst(roleID, name);
						});
					});
				} else {
					Object.entries(trackCredits).forEach(([roleID, creators]) => {
						Object.keys(creators).forEach((name) => {
							refs.push({ roleID, name });
							recordFirst(roleID, name);
						});
					});
				}
				trackCreatorOrder.set(`${i + 1}.${j + 1}`, refs);

				Object.entries(trackCredits).forEach(([roleID, creators]) => {
			const rs = credits[roleID] = credits[roleID] || {};
					Object.entries(creators).forEach(([name, pd]) => {
			const pd0 = rs[name] = rs[name] || new PersonData();
						pd0.parts.push([i + 1, j + 1]);
					});
				});
				return {
					title: rt.title,
			comment: rt.comment,
			duration: rt.duration ?? undefined,
			line: rt.line,
				}
			});
		});

		if (options.shouldAutofillArrangment && Role.C in credits) {
            const gather = (role: Role): [string[], string[][][]] => {  // plist0[], plist[disc-1][track-1][]
				const plist0: string[] = [];
                const plist: string[][][] = all_tracks.map(disc => Array.from({ length: disc.length }, () => []));
				Object.entries(credits[role] ?? {}).forEach(([name, pd]) => {
					if (pd.parts.length === 0) {
						plist0.push(name);
					} else {
						pd.parts.forEach(([d, t]) => plist[d - 1]?.[t - 1]?.push(name));
					}
				});
				return [plist0, plist];
			};
			const [composers0, composers] = gather(Role.C);
			const [arrangers0, arrangers] = gather(Role.A);
            const creditA = credits[Role.A] = credits[Role.A] ?? {};
			if (arrangers0.length === 0) {
                composers0.forEach(name => {
					creditA[name] = creditA[name] ?? new PersonData();
				});
			}
            arrangers.forEach((disc, i) => disc.forEach((names, j) => {
				if (names.length > 0) return;
                composers[i][j].forEach(name => {
					creditA[name] = creditA[name] ?? new PersonData();
					creditA[name].parts.push([i + 1, j + 1]);
				});
            }));
		}

		// autofill 补出来的编曲者不在曲目 credit 行里：追加到全局首次出现顺序末尾；
		// 曲目本地顺序里没有它们，排序时会自然排在该曲目已有成员之后。
		Object.entries(credits[Role.A] ?? {}).forEach(([name]) => recordFirst(Role.A, name));

		// convert parts from [disc, track][] to (track[])[disc-1]
        Object.values(credits).forEach(creatorData => Object.values(creatorData).forEach(pd => {
			if (pd.parts.length === 0) return; // empty parts means participation in all tracks
			const p = Array.from({ length: all_tracks.length }, () => new Set<number>());
			pd.parts.forEach(([d, t]) => p[d - 1]?.add(t) ?? console.warn(`Disc ${d} does not exist`));
            pd.parts = p.map(s => Array.from(s).sort((a, b) => a - b));
        }));

		const release = new Release(credits, all_tracks, name2character, options);
		release.trackCreatorOrder = trackCreatorOrder;
		release.firstAppearanceOrder = firstAppearanceOrder;
		await release.assignRelaMap();
		// release.normalizeCustomRoles();
		return release;
	}
	private async assignRelaMap() {
        const allCreators = Array.from(new Set<string>([
            ...Object.values(this.credits).flatMap(Object.keys),
            // 连接词写法（`A feat. B` / `A × B` / `A & B`）：
            // 把每个单元也放进解析池，这样两边的人都能各自关联上，
            // 而显示与 patch 文本仍旧用完整写法。
            ...creatorUnitNames(this.credits, { artistRole: Role.V, useArtistJoiners: this.useArtistJoiner }),
            // 角色曲老写法（`角色 starring 声优`）：声优要像 `(CV.声优)` 那样
            // 建立关联就得进池子；角色名不进（它是角色，不是人物）。
            ...starringCvNames(this.credits),
            // 团体标注（`早餐 @A8RECORDS`）：只把 `@` 左边的人名放进池子，
            // 团体名既不关联、也不作为条目出现在关联概览里。
            ...circleHeadNames(this.credits),
            // 组合写法（`La prière (棗いつき, nayuta)`）：括号里的成员各自进池子，
            // 组合名本身既不关联、也不作为条目出现在关联概览里。
            ...groupMemberNames(this.credits),
        ])).filter((name) => name.trim() !== '');
		const qr = await queryNameOrAliasBulk(allCreators);
		this.relaMap = new Map(allCreators.map((creator, i) => [creator, qr[i]]));
	}

	/**
	 * Group creators by roles.
	 * e.g. [["作曲", ["A", "B"]], ["作词", ["A", ...
	 */
	intoRoleSummary(name2staff: ResolvedRelaMap): [string, string[]][] {
		function firstAppear(p: number[][]): number {
			if (p.length === 0) return -1;
            const disc = p.findIndex(x => x.length > 0);
			if (disc === -1) return -1;
			return 1000 * disc + p[disc][0];
		}

		// remove custom- prefix
		function displayRoleName(roleID: string): string {
			if (roleID.startsWith('custom-')) {
				return roleID.slice(7);
			}
			return roleID;
		}

		// `Object.keys` 会把 `11` 这样的数字名排到最前；
		// 用解析时记录的真实首次出现顺序做 fa 相同时的 tie-break。
		const firstRank = new Map<string, number>();
		this.firstAppearanceOrder.forEach((ref, i) => {
			const key = `${ref.roleID}\u0000${ref.name}`;
			if (!firstRank.has(key)) firstRank.set(key, i);
		});

		const rs = Object.entries(this.credits).map(([roleID, creators]) => {
            const fa = Object.fromEntries(Object.entries(creators).map(([c, { parts }]) => [c, firstAppear(parts)]));
			// 艺术家职位开关开着时保留连接词写法（`MK & Kanae Asaba`）；
			// 关掉后与其他职位一样展开成单元（回退成普通多名并列 `MK、Kanae Asaba`），
			// 否则 `福富雅之(1,2,4,5)` 与 `藤本記子 & 福富雅之(3)` 会让 Infobox 里重复出现同一个名字。
			const isArtist = roleID === Role.V;
			const keepComposed = isArtist && this.useArtistJoiner;
			const seen = new Set<string>();
			const names: string[] = [];

			Object.entries(creators)
				.sort(([a, _], [b, __]) => {
					const byAppear = fa[a] - fa[b];
					if (byAppear) return byAppear;
					const ra = firstRank.get(`${roleID}\u0000${a}`) ?? Number.MAX_SAFE_INTEGER;
					const rb = firstRank.get(`${roleID}\u0000${b}`) ?? Number.MAX_SAFE_INTEGER;
					return ra - rb;
				})
				.forEach(([c, _]) => {
					const entries: [string, string | undefined][] = keepComposed
						? [[c, name2staff.get(c)?.[0]?.name]]
						: this.expandCreatorUnits(c, name2staff);

					entries.forEach(([unit, staffName]) => {
						// Infobox 走专用版本：逐单元补 `别名 (现名)`、去掉已含在名字里的冗余标注
						const formatted = this.formatCreatorForInfobox(
							unit,
							staffName,
							name2staff,
							keepComposed
						);
						if (seen.has(formatted)) return;
						seen.add(formatted);
						names.push(formatted);
					});
				});

			return [displayRoleName(roleID), names] as [string, string[]];
		});
		const rsc = this.coalesceInstrumentalRoles(rs);
        const emptyRoles = new Set<string>(Object.values(Role).slice(1))
		rsc.forEach(([roleID, _]) => emptyRoles.delete(roleID));
        return rsc.concat(Array.from(emptyRoles).map(roleID => [roleID, []]));
	}

	/**
	 * 复合写法按单元各自格式化，与预览端（Preview.svelte 逐单元渲染）保持一致。
	 *
	 * 不这么做的话，`别名 (现名)` 会被判在「整条名字」粒度上：整条 `MK & Kanae Asaba`
	 * 里没有现名 `浅場佳苗`（它只出现在单元 `Kanae Asaba` 上），判据与单元粒度不一致，
	 * 于是预览补、Infobox 漏。整条补同样不对——某个成员的现名会被挂到整条末尾。
	 *
	 * 返回 null 表示不是复合写法，按整条处理。
	 */
	private formatComposedParts(
		name: string,
		formatUnit: (unit: string, staffName: string | undefined) => string,
		name2staff?: ResolvedRelaMap,
		allowComposed = true
	): string | null {
		// 团体标注（`早餐 @A8RECORDS`）：`@` 左边是人名，右边只是团体文本。
		// 与角色曲写法一样，这不是艺术家连接词，不受 `allowComposed` 开关影响。
		const atCircle = splitCircleCredit(name);
		if (atCircle) {
			const staffName = name2staff?.get(atCircle.name)?.[0]?.name;
			return `${formatUnit(atCircle.name, staffName)}${atCircle.suffix}`;
		}

		// 组合写法（`La prière (棗いつき, 藍月なくる, nayuta)`）：组合名只作文本，
		// 括号内成员逐个格式化（补 `别名 (现名)`），分隔符与括号保持原文。
		// 与 `@` 团体标注一样，不受艺术家开关影响。
		const group = splitGroupMembers(name);
		if (group) {
			return `${formatUnit(group.head, undefined)}${renderGroupMembers(group, (member) =>
				formatUnit(member, name2staff?.get(member)?.[0]?.name)
			)}`;
		}

		// 艺术家开关关掉时：连接词写法整条保留，不做逐单元处理
		if (!allowComposed) return null;

		// 角色曲老写法：角色不是人物（不补现名），只有声优补
		const starring = resolvePlainStarring(name);
		if (starring) {
			return `${starring.character} ${STARRING_WORD} ${formatUnit(
				starring.cv,
				name2staff?.get(starring.cv)?.[0]?.name
			)}`;
		}

		const units = name2staff ? resolveArtistUnits(name, name2staff, shouldJoinStarring(name)) : null;
		if (!units) return null;

		return units
			.map((unit, i) => (i > 0 ? unit.joiner : '') + formatUnit(unit.text, unit.staff?.name))
			.join('');
	}

	/**
	 * 把连接词写法拆成单元，供 Infobox 的非艺术家职位使用。
	 * 刻意不展开 `角色 starring 声优`：那是显示形式，Infobox 里要原样保留。
	 */
	private expandCreatorUnits(name: string, name2staff?: ResolvedRelaMap): [string, string | undefined][] {
		const units = name2staff ? resolveArtistUnits(name, name2staff, shouldJoinStarring(name)) : null;
		if (units) return units.map((u) => [u.text, u.staff?.name]);

		return [[name, name2staff?.get(name)?.[0]?.name]];
	}

	formatCreator(
		name: string,
		primaryName: string | undefined,
		name2staff?: ResolvedRelaMap,
		allowComposed = true
	): string {
		const composed = this.formatComposedParts(
			name,
			(unit, staffName) => this.formatCreator(unit, staffName, name2staff, allowComposed),
			name2staff,
			allowComposed
		);
		if (composed !== null) return composed;

		let r = name;
		if (primaryName && name !== primaryName) {
			r = `${name} (${primaryName})`;
		}
		const character = this.name2character.get(name);
		if (character) {
			const [cvMarker, char] = character;
			r = `${char}(CV${cvMarker}${r})`;
		}
		return r;
	}

	/**
	 * Infobox 专用版的 formatCreator：`名字 (主名)` 只为帮 bgm 关联到本人，
	 * 主名已经出现在名字里时（ぐぅせぇguse、Masahiro "Godspeed" Aoki）纯属冗余，去掉。
	 *
	 * 刻意与 formatCreator 分开：patch 文本（patchExport）原样保留这类冗余标注，
	 * 维基端组件的识别依赖它——两边不要合并。预览（Preview.svelte）复用同一组函数。
	 */
	formatCreatorForInfobox(
		name: string,
		primaryName: string | undefined,
		name2staff?: ResolvedRelaMap,
		allowComposed = true
	): string {
		const composed = this.formatComposedParts(
			name,
			(unit, staffName) => this.formatCreatorForInfobox(unit, staffName, name2staff, allowComposed),
			name2staff,
			allowComposed
		);
		if (composed !== null) return composed;

		let r = stripRedundantAlias(name);
		if (primaryName && !containsNormalizedName(r, primaryName)) {
			r = `${r} (${primaryName})`;
		}
		const character = this.name2character.get(name);
		if (character) {
			const [cvMarker, char] = character;
			r = `${char}(CV${cvMarker}${r})`;
		}
		return r;
	}

	private coalesceInstrumentalRoles(rs: [string, string[]][]): [string, string[]][] {
		if (rs.every(([roleID]) => !PREFIXABLE_ROLES.some((base) => roleID.startsWith(base + '-')))) {
			return rs;
		}
		// Original construct format：|乐器= 创作者1 (乐器1)、创作者2 (乐器2)
		if (this.useOriginalSplitRolesFormat) {
			const result = [...rs];
			PREFIXABLE_ROLES.forEach((base) => {
				if (!result.some(([roleID]) => roleID.startsWith(base + '-'))) return;
				let entry = result.find(([roleID]) => roleID === base);
				if (!entry) result.push((entry = [base, []]));
				for (let i = result.length - 1; i >= 0; i--) {
					const [roleID, creators] = result[i];
					if (!roleID.startsWith(base + '-')) continue;
					const subName = roleID.slice(base.length + 1);
					entry[1].push(...creators.map((c) => `${c} (${subName})`));
					result.splice(i, 1);
				}
			});
			return result;
		}
		// New construct format：乐器1 & 乐器2：A、B / 乐器3：C、D
		// if member sets are identical, merge them into one group.
		const rest: [string, string[]][] = [];
		const byBase = PREFIXABLE_ROLES.map((base) => ({
			base,
			manual: [] as string[],
			groups: new Map<string, string[]>()
		}));
		rs.forEach(([roleID, creators]) => {
			const rec = byBase.find(({ base }) => roleID === base || roleID.startsWith(base + '-'));
			if (!rec) {
				rest.push([roleID, creators]);
				return;
			}
			if (roleID === rec.base) {
				rec.manual = creators;
			} else {
				rec.groups.set(roleID.slice(rec.base.length + 1), creators);
			}
		});
		const sig = (names: string[]) => [...names].sort().join('\u0000');
		const result: [string, string[]][] = [...rest];
		byBase.forEach(({ base, manual, groups }) => {
			if (manual.length === 0 && groups.size === 0) return;
			// merge groups with identical member sets
			const merged: [string[], string[]][] = [];
			const seen = new Set<string>();
			for (const [subName, creators] of groups) {
				if (seen.has(subName)) continue;
				const s = sig(creators);
				const names = [subName];
				for (const [subName2, creators2] of groups) {
					if (subName2 === subName || seen.has(subName2)) continue;
					if (sig(creators2) === s) {
						names.push(subName2);
						seen.add(subName2);
					}
				}
				seen.add(subName);
				merged.push([names, creators]);
			}
			const groupTexts: string[] = [];
			if (manual.length > 0) groupTexts.push(manual.join('、'));
			merged.forEach(([names, creators]) =>
				groupTexts.push(`${names.join(' & ')}: ${creators.join('、')}`)
			);
			result.push([base, [groupTexts.join(' / ')]]);
		});
		return result;
	}

	/**
	 * List creators (bgm_id) along with their role-track info.
	 * e.g. [[10042, [["作曲", "1,3"], ["作词", "2"]]], ...
	 */
	intoCreatorSummary(name2staff: ResolvedRelaMap): [number, [string, string][]][] {
		let r = new Map<number, Map<string, number[][]>>(); // staff_id -> { role -> tracks }
		Object.entries(this.credits).forEach(([roleID, creators]) => {
			const pbase = PREFIXABLE_ROLES.find((base) => roleID.startsWith(base + '-'));
			if (pbase) roleID = pbase;
			Object.entries(creators).forEach(([creator, pd]) => {
				// 组合写法（`La prière (棗いつき, nayuta)`）：组合名不关联，括号内成员各自关联
				const group = splitGroupMembers(creator);
				// 团体标注（`早餐 @A8RECORDS`）：只关联 `@` 左边的人名
				const target = splitCircleCredit(creator)?.name ?? creator;
				// 角色曲老写法（`角色 starring 声优`）
				const starring = group ? null : resolvePlainStarring(target);
				// 连接词写法（`A feat. B`）：艺术家职位才认艺术家专用连接词（受开关控制）；
				// 关掉时回退成通用分隔（`& / × / +`），其他职位同样只认通用分隔
				const targets: [string, Staff | undefined][] = group
					? group.members.map(
							(member) => [member, name2staff.get(member)?.[0]] as [string, Staff | undefined]
						)
					: starring
						? [[starring.cv, name2staff.get(starring.cv)?.[0]]]
						: (matchCreatorUnits(
								target,
								name2staff,
								shouldJoinStarring(target),
								roleID === Role.V && this.useArtistJoiner
							) ?? [[target, name2staff.get(target)?.[0]]]);

				targets.forEach(([, staff]) => {
					if (!staff) return;
					const rtm = r.get(staff.id) ?? new Map<string, number[][]>();
					let parts = pd.parts;
					if (rtm.has(roleID)) {
						// in case of multiple alias, merge parts
						parts = rtm.get(roleID)!.map((a, i) => Array.from(new Set([...a, ...parts[i]])));
					}
					rtm.set(roleID, parts);
					r.set(staff.id, rtm);
				});
			});
		});
		const isMultiDisc = this.tracks.length > 1;
		return Array.from(r.entries()).map(([staffID, rtm]) => {
			const rts = Array.from(rtm.entries()).map(([roleID, tr]) => {
				if (tr.length === 0) return [roleID, ''];
				return [roleID, isMultiDisc ? multiDiscPageNoJoin(tr) : pagenoJoin(tr[0])];
			}) as [string, string][];
			return [staffID, rts];
		});
	}

	/**
	 * List per-track creator info.
	 */
	intoTrackSummary(): [CreditsText, CreditsText[][]] {
		const r0: CreditsText = {};
        const r = this.tracks.map((disc) => Array.from({ length: disc.length }, () => ({} as CreditsText)));
		Object.entries(this.credits).forEach(([roleID, creators]) => {
			Object.entries(creators).forEach(([creator, pd]) => {
				if (pd.parts.length === 0) {
					r0[roleID] = r0[roleID] || [];
					r0[roleID].push(creator);
					return;
				}
                pd.parts.forEach((p, i) => p.forEach(j => {
						const rij = r[i]?.[j - 1];
						if (!rij) {
							console.warn(`Disc ${i + 1} track ${j} does not exist`);
							return;
						}
						rij[roleID] = rij[roleID] || [];
						rij[roleID].push(creator);
                }));
			});
		});

		// 每首曲目按自己的 credit 行顺序恢复成员顺序
		r.forEach((disc, i) => {
			disc.forEach((tc, j) => {
				const refs = this.trackCreatorOrder.get(`${i + 1}.${j + 1}`);
				if (!refs?.length) return;

				Object.keys(tc).forEach((roleID) => {
					const roleRefs = refs.filter((ref) => ref.roleID === roleID);
					if (!roleRefs.length) return;
					tc[roleID] = sortByCreditOrder(tc[roleID], (name) => name, roleRefs);
				});
			});
		});

		// 条目级（parts 为空）也按首次出现顺序
		Object.entries(r0).forEach(([roleID, names]) => {
			const refs = this.firstAppearanceOrder.filter((ref) => ref.roleID === roleID);
			r0[roleID] = sortByCreditOrder(names, (name) => name, refs);
		});

		return [r0, r];
	}
}

/** 括号还没闭合（`kaztora (森羅`）：说明括号里的名字被分隔符切开了 */
function hasUnclosedParen(text: string): boolean {
	let depth = 0;

	for (const ch of text) {
		if (ch === '(' || ch === '（') depth++;
		else if (ch === ')' || ch === '）') depth = Math.max(0, depth - 1);
	}

	return depth > 0;
}

function parseSongCredit(
	cfs: CreditField[],
	name2character: Map<string, [string, string]>,
	trimCircle: boolean = true,
	preserveAllSpace: boolean = false
): Credits {
	function testEdge(c0: CreditField, c2: CreditField): boolean {
        if (c0.type !== "creator" || c2.type !== "creator") return false;
		if (preserveAllSpace) return true;
		return /[a-zA-Z]$/.test(c0.value) && /^[a-zA-Z]/.test(c2.value);
	}
	// 浅拷贝数组不够：下面的团体吸收 / 粘连会直接改 CreditField.value。
	// 不拷贝对象会把 raw release 的原始 credit 字段改掉，
	// 下一次 reparse（改设置 / 关联人物）就会在已合并的文本上重复处理。
	let cfs_ = cfs.map((cf) => ({ ...cf }));
	/**
	 * 先把 `《 … 》` 收成一个 creator。
	 * 书名号里整段就是一个名字（不管里面是 `MoAE:.` 还是 `A & B`），
	 * 而语法层把 `《` / `》` 单独出 token，会导致它两侧的连接词碎片接不上：
	 * `A × 《B:C》 feat.D` 会被切成 `A ×` / `B:C` / `feat.D` 三段。
	 */
	{
		const collapsed: CreditField[] = [];
		for (let i = 0; i < cfs_.length; i++) {
			if (cfs_[i].type === '《') {
				const close = cfs_.findIndex((f, j) => j > i && f.type === '》');
				if (close > i) {
					const inner = cfs_
						.slice(i + 1, close)
						.map((f) => f.value)
						.join('')
						.trim();
					if (inner) {
						markQuotedCreatorName(inner);
						collapsed.push({ type: 'creator', value: inner });
					}
					i = close;
					continue;
				}
			}
			collapsed.push(cfs_[i]);
		}
		cfs_ = collapsed;
	}
	/**
	 * 分隔符两侧是否属于同一个名字（是则返回合并后的名字文本）：
	 * 1. 拉丁字母相邻：原有规则，`Masahiro "Godspeed" Aoki`；
	 * 2. 连接词碎片：语法层按分隔符切字符，`A feat. B` / `A starring B` / `A × B`
	 *    会被切成碎片，这里粘回完整写法，供 splitArtistUnits / splitStarringCredit 识别；
	 * 3. `&` 本身是分隔符（`A & B`），连着符号一起粘回来；
	 * 4. `@` 团体标注（`早餐 @A8RECORDS`）：`@` 前的空格不是分隔符，
	 *    `@A8RECORDS` 与左边的人名粘回一条（团体名不参与关联）。
	 */
	const glueName = (sep: CreditField, prev: CreditField, next: CreditField): string | null => {
		if (prev?.type !== "creator" || next?.type !== "creator") return null;

		// `&` 在语法层是分隔符，而且连续的「分隔符字符」会并成一个 token，
		// 所以 `A & B` 的分隔符实际是 `" & "`（两侧带空格），要按连接符处理
		if (/^\s*[&＆]+\s*$/.test(sep.value)) {
			return `${prev.value} ${sep.value.trim().replace(/＆/g, '&')} ${next.value}`;
		}
		if (!/^\s+$/.test(sep.value)) return null;

		// 团体标注（`早餐 @A8RECORDS`）：`@` 前的空格不是分隔符，两段属于同一条 credit
		if (isAtCircleFragment(next.value)) return `${prev.value} ${next.value}`;

		// 组合写法（`La prière` + `(棗いつき, nayuta)`）：括号成员列表单独成 token 时粘回去
		if (isStandaloneMemberParen(next.value)) return `${prev.value} ${next.value}`;

		const glue =
			testEdge(prev, next) ||
			isJoinerFragment(prev.value) ||
			isJoinerFragment(next.value) ||
			endsWithJoinerFragment(prev.value) ||
			startsWithJoinerFragment(next.value);
		if (!glue) return null;

		return `${prev.value} ${next.value}`;
	};

	// 团体标注：`@` 后面的团体名可能含 `:` `/` 或空格（`@8:48` / `@A8 RECORDS`），
	// 括号团体名也可能含空格（`(森羅 万象)`）。语法层会把这些分隔符切开，
	// 必须在下面的粘连循环（它会删掉未参与粘连的分隔符）之前先吞成一条 credit。
	{
		let mode: 'at' | 'paren' | null = null;

		for (let i = 0; i < cfs_.length; i++) {
			const cf = cfs_[i];

			if (cf.type === "role") {
				mode = null;
				continue;
			}

			if (cf.type === "creator") {
				// `阿澜` + ` ` + `@8`：`@` 碎片与左边的人名合并
				if (
					isAtCircleFragment(cf.value) &&
					i >= 2 &&
					cfs_[i - 2].type === "creator" &&
					cfs_[i - 1].type === "creatorSeparator" &&
					!/^[、,，；;]+$/.test(cfs_[i - 1].value.trim())
				) {
					cfs_[i - 2].value += cfs_[i - 1].value + cf.value;
					cfs_.splice(i - 1, 2);
					i -= 3;
					continue;
				}

				// 括号还没闭合：说明括号里的名字被分隔符切开了，继续粘
				if (mode === 'paren' && hasUnclosedParen(cf.value)) continue;
				const split = splitCircleCredit(cf.value);
				// `早餐 @ A8:48`：单独的 `@` 还没接上团体名，继续吞后面的碎片
				const pendingAt = /(?:^|\s)@$/.test(cf.value);
				mode =
					split?.kind === 'at' || pendingAt
						? 'at'
						: hasUnclosedParen(cf.value)
							? 'paren'
							: null;
				continue;
			}

			if (cf.type !== "creatorSeparator" || !mode) continue;

			// `@` 团体名遇到列表分隔符就结束（后面是另一个人）；括号里则继续吞到右括号
			if (mode === 'at' && /^[、,，；;]+$/.test(cf.value.trim())) {
				mode = null;
				continue;
			}

			const prev = cfs_[i - 1];
			const next = cfs_[i + 1];
			if (!prev || prev.type !== "creator" || !next || next.type !== "creator") {
				mode = null;
				continue;
			}

			prev.value += cf.value + next.value;
			cfs_.splice(i, 2);
			i--;
			if (mode === 'paren' && !hasUnclosedParen(prev.value)) mode = null;
		}
	}
	// merge creator fragments; remove creatorSeperator
	for (let i = 0; i < cfs_.length; i++) {
        if (cfs_[i].type !== "creatorSeparator") { continue; }
        if (i === 0) { cfs_.splice(0, 0, { type: "creator", value: "" }); i++; }
        else if (i === cfs_.length - 1) { cfs_.push({ type: "creator", value: "" }); }

		const merged = glueName(cfs_[i], cfs_[i - 1], cfs_[i + 1]);
		if (merged !== null) {
			cfs_.splice(i - 1, 3, { type: "creator", value: merged.trim() });
			i--;
		} else {
			cfs_.splice(i, 1);
		}
	}
	// extract characters from "character (CV: name)"
	for (let i = 0; i < cfs_.length; i++) {
        if (cfs_[i].type !== "cv_conj") continue;
		const cfv = cfs_[i].value;
		if ([')', '）'].includes(cfv)) {
			cfs_.splice(i, 1);
			continue;
		}
		let cvMarker = ['|', '｜'].includes(cfv) ? ':' : cfv.trim().slice(-1);
		if (cvMarker === '：') cvMarker = ':';
		const [c0, c2] = [cfs_[i - 1], cfs_[i + 1]];
        if (c0?.type !== "creator" || c2?.type !== "creator") {
			cfs_.splice(i, 1);
			continue;
		}
		name2character.set(c2.value, [cvMarker, c0.value]);
		cfs_.splice(i - 1, 2);
		i--;
	}
	// assign creators to roles (and mental gymnastics for parts & CVs)
	let credits: Credits = {};
	const creditOrder = new Map<string, string[]>();
	let roleIDs = new Set<string>();
	let lastPersonData: PersonData[] | null = null; // role: creator(parts), ...
	let lastRoleParts: [number, number][] | null = null; // role(parts): creator
	// 处于《》之间（`《A & B》`）：中间整段是一个名字，登记下来供连接词层跳过拆分
	let pendingQuoted = false;
    cfs_.forEach(cf => {
		switch (cf.type) {
            case "《":
				pendingQuoted = true;
				break;
            case "》":
				pendingQuoted = false;
				break;
            case "role":
				if (lastPersonData) {
					roleIDs.clear();
					lastPersonData = null;
				}
				lastRoleParts = null;
				const roleName = cf.value.trim();
				if (PREFIXABLE_ROLES.some((base) => roleName.startsWith(base + '-'))) {
					roleIDs.add(roleName);
					break;
				}
				// custom roles support
				else if (roleName.startsWith('custom-')) {
					roleIDs.add(roleName);
					break;
				}
				const rids = ROLE_MAP[roleName.toLowerCase()];
				if (!rids) {
					console.warn(`Unknown role tag: ${cf.value}`);
					break;
				}
				rids.forEach(rid => roleIDs.add(rid));
				break;
            case "creator":
				let name = cf.value;
				// 组合写法（`La prière (棗いつき, nayuta)`）的括号是成员列表，不能当团体名清掉
				if (trimCircle && !splitGroupMembers(name)) {
                    name = name.replace(/[(（].+[）)]$/, "").trim();
				}
				// 空/空白名字（例如行尾遗留分隔符补出的占位 creator）不进 credits：
				// 保留括号社团名的设置下同样要挡住，否则会拿空名去查关联库。
				if (!name.trim()) break;
				if (pendingQuoted) {
					markQuotedCreatorName(name);
				} else {
					// `@` 后空格的写法变体归一成同一个名字，避免同一个人在 credits 里出现两次
					name = normalizeAtCircleCredit(name);
				}
                lastPersonData = Array.from(roleIDs).map(rid => {
                    const rs = credits[rid] = credits[rid] || {};
                    if (!(name in rs)) {
                        const names = creditOrder.get(rid) ?? [];
                        names.push(name);
                        creditOrder.set(rid, names);
                    }
                    return rs[name] = rs[name] || new PersonData();
				});
				if (lastRoleParts) {
                    lastPersonData.forEach(p => p.parts.push(...lastRoleParts!));
				}
				break;
            case "parts":
                const partsString = cf.value.trim().slice(1, -1).replace(/^(Tr|tr|M|m)[\.-]?\s*/, "");
				const parts = parsePart(partsString); // for now it's [disc, track][]; will be converted number[disc-1][track]
				if (!lastPersonData) {
					lastRoleParts = parts;
					break;
				}
                lastPersonData.forEach(p => p.parts.push(...parts));
				break;
		}
	});
	(credits as CreditsWithOrder)[CREDIT_ORDER] = creditOrder;
	return credits;
}

const RE_TR = /^(Tr|tr|TR|Track|track|TRACK|M)?[.．]?\d+[.．]?\s*/;
function normalizeTitles(titles: string[]): string[] {
    titles = titles.map(title => title.trim());
    if (titles.length < 2) { return titles; }
	// remove Tr.01 prefix
	if (titles.every((title, i) => i % 2 == 1 || RE_TR.test(title))) {
        titles = titles.map(title => title.replace(RE_TR, ""));
	}
	return titles;
}

function _pagenoJoin(arr: number[]): string[] {
	let a = [...arr, Infinity];
	let r = [];
	let start = a[0];
	for (let i = 1; i < a.length; i++) {
        if (a[i] - a[i - 1] === 1) { continue; }
		const rlen = a[i - 1] - start + 1;
        r.push(...(rlen === 1 ? [`${start}`] : rlen === 2 ? [`${start}`, `${a[i - 1]}`] : [`${start}-${a[i - 1]}`]));
		start = a[i];
	}
	return r;
}

/// e.g. [1, 2, 3, 5, 6, 7, 9, 10] => "1-3,5-7,9,10"
export function pagenoJoin(arr: number[]): string {
    return _pagenoJoin(arr).join(",");
}

export function multiDiscPageNoJoin(arr: number[][]): string {
	const r = [];
	for (const [i, a] of arr.entries()) {
        if (a.length === 0) { continue; }
        r.push(_pagenoJoin(a).map(s => `${i + 1}.${s}`).join(", "));
	}
    return r.join(", ");
}
