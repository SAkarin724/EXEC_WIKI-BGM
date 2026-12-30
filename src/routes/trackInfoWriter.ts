import { type Release, type Credits, type TrackInfoWriteOptions } from "$lib/importSource";
import { type Track, secondsToTrackDuration } from "$lib/importSource/common";
import { RE_ROLE_KEYWORD, pagenoJoin, multiDiscPageNoJoin, Role, stripRedundantAlias, Release as FormalRelease } from "./postprocess";
import { hasArtistJoinerSyntax, isComposedName, matchCreatorUnits, resolvePlainStarring, shouldJoinStarring, splitArtistUnits } from "./artistJoiner";
import { isQuotedCreatorName } from "./nameQuoting";
import { splitStarringCredit } from "./starringCredit";
import { splitCircleCredit } from "./circleCredit";
import { groupMemberSegments, renderGroupMembers, splitGroupMembers } from "./groupCredit";
import type { ResolvedRelaMap } from "./disambiguation";
import { orderedEntries } from "$lib/bangumiUtils";

const RE_SEP = /[ 　\t&＆:：\/・、；,]/;
const RE_LATIN_SPACE = /[A-Za-z] [A-Za-z]/;

export { type Release };

/**
 * 曲目行：标题 + 可选时长 + 可选 `// 注释`。
 *
 * 标题含职位关键词（`歌`、`曲` 这类单字也算）时用书名号括起来，避免被当成
 * 制作人员行解析；时长写在书名号外面，`《13 星与舫的幽歌》 (01:41)`——
 * 括进书名号里会连时长一起当成标题（语法里 `duration` 是标题之后的独立节点）。
 */
function formatTrackTitle(tr: Track, index: number, count: number): string {
    const base = count > 1 ? `${String(index + 1).padStart(2, '0')} ${tr.title}` : tr.title;
    let t = RE_ROLE_KEYWORD.test(base) ? `《${base}》` : base;
    if (typeof tr.duration === 'number' && tr.duration > 0) {
        t += ` (${secondsToTrackDuration(tr.duration)})`;
    }
    if (tr.comment) t += ` // ${tr.comment}`;
    return t;
}

export function writeTrackInfo(
    info: Release,
    style: 'parts' | 'tracks' | 'import' | 'default' = 'default',
    options: TrackInfoWriteOptions = {}
): string {
    info = applyWriteOptions(info, options);
    switch (style) {
        case 'parts': return writeTrackInfoCreditParts(info);
        case 'tracks': return writeTrackInfoCreditTracks(info);
        case 'import': return writeTrackInfoCreditImport(info);
    }
    // Use the parts-style credits only for simple cases; otherwise use the tracks-style credits.
    if (info.discs.length > 1) return writeTrackInfoCreditTracks(info);
    const trackCreators = new Set<string>();
    info.discs.forEach((disc) => {
        disc.tracks.forEach((tr) => {
            Object.values(tr.credits).forEach((names) => {
                names.forEach((name) => trackCreators.add(name));
            });
        });
    });
    if (trackCreators.size >= 5) return writeTrackInfoCreditTracks(info);
    return writeTrackInfoCreditParts(info);
}

/**
 * 「曲目列表」与「制作人员」是两个独立开关时，把不写的那一半摘掉：
 * - `credits: false`：丢条目级与逐曲制作人员，只留曲目行；
 * - `tracks: false`：丢曲目的时长与注释，但保留标题——逐曲制作人员要写在曲目行下面，
 *   标题是它的归属锚点，整行去掉就不知道是谁的职员了。
 */
function applyWriteOptions(info: Release, { tracks = true, credits = true }: TrackInfoWriteOptions): Release {
    if (tracks && credits) return info;
    return {
        credits: credits ? info.credits : {},
        discs: info.discs.map((disc) => ({
            tracks: disc.tracks.map((tr) => ({
                title: tr.title,
                comment: tracks ? tr.comment : '',
                duration: tracks ? tr.duration : undefined,
                credits: credits ? tr.credits : {},
            })),
        })),
    };
}

function writeTrackInfoCreditTracks(info: Release): string {
    const isMulti = info.discs.length > 1;
    let trackInfo = Object.keys(info.credits).length > 0 ? formatCredits(info.credits) + '\n' : '';
    trackInfo += info.discs.map((disc) => {
        let s = isMulti ? "\nDISC\n" : "";
        s += disc.tracks.map((tr, i) => {
            let t = formatTrackTitle(tr, i, disc.tracks.length);
            t += '\n';
            if (Object.keys(tr.credits).length > 0) {
                t += formatCredits(tr.credits);
            }
            return t;
        }).join('\n');
        return s;
    }).join('\n');
    return trackInfo;
}

/**
 * 导入专用的曲目信息：每首曲目按 credits 里的角色 / 成员原顺序写成
 * `角色：名字、名字`，不合并到全专辑的聚合行，也不按人名重排。
 * 这样 parser 重新读入后，Preview / patch 的每首曲目成员顺序与 Patch 一致。
 */
function writeTrackInfoCreditImport(info: Release): string {
    const isMulti = info.discs.length > 1;
    let trackInfo = Object.keys(info.credits).length > 0 ? formatCreditsInputOrder(info.credits) + '\n' : '';

    trackInfo += info.discs.map((disc) => {
        let s = isMulti ? "\nDISC\n" : "";
        s += disc.tracks.map((tr, i) => {
            let t = formatTrackTitle(tr, i, disc.tracks.length);
            t += '\n';
            if (Object.keys(tr.credits).length > 0) {
                t += formatCreditsInputOrder(tr.credits);
            }
            return t;
        }).join('\n\n'); // 曲目之间空一行，导入后更易读，也方便按曲目定位
        return s;
    }).join('\n');

    return trackInfo;
}

/** 按 credits 里的角色顺序、成员数组顺序写成 rkgk 的 `角色：名字、名字` */
function formatCreditsInputOrder(credits: Credits): string {
    return orderedEntries(credits)
        .map(([role, names]) => `${role}：${names.map(nameEscape).join('、')}`)
        .join('\n');
}

function writeTrackInfoCreditParts(info: Release): string {
    const isMulti = info.discs.length > 1;
    let trackInfo = Object.keys(info.credits).length > 0 ? formatCredits(info.credits) + '\n' : '';

    const pt = {} as Record<string, Record<string, number[][]>>;
    info.discs.forEach((disc, i) => {
        disc.tracks.forEach((tr, j) => {
            Object.entries(tr.credits).forEach(([role, names]) => {
                pt[role] = pt[role] ?? {};
                names.forEach((name) => {
                    pt[role][name] = pt[role][name] ?? Array(info.discs.length).fill(null).map(() => []);
                    pt[role][name][i].push(j + 1);
                });
            });
        });
    });
    const creditLines = orderedEntries(pt).map(([role, names]) => {
        return `${role}：${Object.entries(names).map(([name, ps]) => {
            return `${nameEscape(name)}(${isMulti ? multiDiscPageNoJoin(ps) : pagenoJoin(ps.flat())})`;
        }).join('、')}\n`;
    }).join('');
    // 不写制作人员（只导入曲目列表）时不留空行
    if (creditLines) trackInfo += creditLines + '\n';

    trackInfo += info.discs.map((disc) => {
        let s = isMulti ? "\nDISC\n" : "";
        s += disc.tracks.map((tr, i) => {
            let t = formatTrackTitle(tr, i, disc.tracks.length);
            t += '\n';
            return t;
        }).join('\n');
        return s;
    }).join('\n');
    return trackInfo;
}

export function fromFormalRelease(rf: Readonly<FormalRelease>, name2staff?: ResolvedRelaMap): Release {
    const r: Release = {
        credits: {},
        discs: rf.tracks.map((d) => ({
            tracks: d.map((t) => ({ title: t.title, comment: t.comment, duration: t.duration, credits: {} }))
        }))
    }
    let pushCredit: (credit: Credits, role: string, name: string) => void;
    if (name2staff) { // only include matched credits
        pushCredit = (credit: Credits, role: string, name: string) => {
            credit[role] = credit[role] ?? [];
            const staff = name2staff.get(name)?.[0];
            if (staff) {
                credit[role].push(staff.name);
                return;
            }
            // 书名号引用（`《A & B》`）：整段是一个名字，原样保留
            // （写出时 nameEscape 会把书名号加回来）
            if (isQuotedCreatorName(name)) {
                credit[role].push(name);
                return;
            }

            // 连接词写法（`A feat. B` / `A & B`）：整体没有唯一人物可对应，
            // 但也不该整条丢掉（曲目列表要用完整写法）。
            // 艺术家职位才认艺术家专用连接词；开关关掉时按通用分隔拆（回退成普通多名并列）
            const units = matchCreatorUnits(
                name,
                name2staff,
                shouldJoinStarring(name),
                role === Role.V && rf.useArtistJoiner
            );
            if (units?.some(([, s]) => s)) {
                credit[role].push(stripRedundantAlias(name));
                return;
            }
            
            // 角色曲老写法（`角色 starring 声优`）：声优是人物，角色不是。
            // 声优对得上就按原写法写出，角色名不会因此被关联。
            const starring = resolvePlainStarring(name);
            if (starring && name2staff.get(starring.cv)?.[0]) {
                credit[role].push(stripRedundantAlias(name));
                return;
            }

            // 组合写法（`La prière (棗いつき, nayuta)`）：成员命中就按原写法写出
            const group = splitGroupMembers(name);
            if (group && group.members.some((member) => name2staff.get(member)?.[0])) {
                credit[role].push(stripRedundantAlias(name));
                return;
            }

            // 团体标注（`早餐 @A8RECORDS`）：只有 `@` 左边的人名参与关联，
            // 命中时保留整条写法（团体名照常显示、不带 ref）。
            const atCircle = splitCircleCredit(name);
            if (atCircle && name2staff.get(atCircle.name)?.[0]) {
                credit[role].push(stripRedundantAlias(name));
            }
        }
    } else {
        pushCredit = (credit: Credits, role: string, name: string) => {
            credit[role] = credit[role] ?? [];
            credit[role].push(rf.formatCreator(name, undefined));
        }
    }
    Object.entries(rf.credits).forEach(([role, nameData]) => {
        if (name2staff) { // remove role annotation
            role = role.split('-')[0];
        }
        Object.entries(nameData).forEach(([name, pd]) => {
            if (pd.parts.length === 0) {
                pushCredit(r.credits, role, name);
                return;
            }
            pd.parts.forEach((discParts, i) => {
                discParts.forEach((j) => {
                    const trij = r.discs[i].tracks[j - 1].credits;
                    pushCredit(trij, role, name);
                });
            });
        });
    });
    return r
}

export { splitStarringCredit, starringCvNames, STARRING_WORD } from './starringCredit';

export function nameEscape(n: string): string {
    // 组合写法（`La prière (棗いつき, 藍月なくる, nayuta)`）：组合名与成员逐个转义，
    // 括号与分隔符保留原文；整条不套书名号，否则组合写法会被直接破坏。
    const group = splitGroupMembers(n);
    if (group) {
        return `${escapePlainName(group.head)}${renderGroupMembers(group, escapePlainName)}`;
    }

    // 团体标注（`早餐 @A8RECORDS`）：`@` 左边单独转义，`@团体` 原样留在外面。
    // 左边需要加书名号时补一个空格，避免 `》@` 粘在一起导致再次解析失败。
    const atCircle = splitCircleCredit(n);
    if (atCircle) {
        const head = nameEscape(atCircle.name);
        const suffix = atCircle.suffix;
        return `${head}${head.endsWith('》') && !/^\s/.test(suffix) ? ' ' : ''}${suffix}`;
    }

    // `角色 starring 声优`：只转义角色名，` starring 声优` 留在外面，
    // 保持这种老写法可读、也能被继续识别
    const starring = splitStarringCredit(n);
    if (starring) {
        return `${nameEscape(starring.character)} starring ${nameEscape(starring.cv)}`;
    }

    if (n.includes('(CV')) {
        const [name, cv] = n.split('(CV', 2);
        return `${nameEscape(name)}(CV${cv.slice(0, 1)}${nameEscape(cv.slice(1, -1))})`;
    }
    // Alias annotation `name (primaryName)`: escape the name only, keeping the
    // `(primaryName)` hint outside the 《》 so the patch stays parseable.
    const alias = n.match(/\s+\(([^()]*)\)$/);
    if (alias?.index != null) {
        return `${nameEscape(n.slice(0, alias.index))} (${alias[1]})`;
    }
    // 书名号引用（`《MK & Kanae Asaba》`）：整段是一个名字。满足原有转义条件
    // （含会被误读的分隔符、含角色关键字），或含连接词写法（会被连接词层重新拆开）时，
    // 写出去要把书名号加回去；否则原样写（书名号是语法转义，不是名字的一部分）。
    if (isQuotedCreatorName(n)) {
        return hasArtistJoinerSyntax(n) || (RE_SEP.test(n) && !RE_LATIN_SPACE.test(n)) || RE_ROLE_KEYWORD.test(n)
            ? `《${n}》`
            : n;
    }

    // 工具自己支持的连接词写法（`藤本記子 & 福富雅之` / `A feat. B` / `角色 starring 声优`）
    // 整体不进书名号：它们能被正确拆成单元，不属于「无法判断是否被错误分割」的情形。
    // 但每个单元自己可能要转义 —— `しゅーりん×MoAE:. feat.Risa Yuzuki` 里的 `MoAE:.`
    // 带 `:`，整体不括的话语法会把这个名字切烂（`×、MoAE:.、feat.Risa Yuzuki`）。
    // 名字里同时有关键字（`作編曲` 之类）时仍然整体括——那种才是真的会被当成制作人员行。
    if (isComposedName(n) && !RE_ROLE_KEYWORD.test(n)) {
        const units = splitArtistUnits(n, shouldJoinStarring(n));
        if (units && units.length > 1) {
            return units
                .map((unit, i) => `${i === 0 ? '' : unit.joiner}${escapePlainName(unit.text)}`)
                .join('');
        }
        return n;
    }

    return escapePlainName(n);
}

/** 不含连接词的名字：命中分隔符 / 职位关键字时整体套书名号 */
function escapePlainName(n: string): string {
    return (RE_SEP.test(n) && !RE_LATIN_SPACE.test(n)) || RE_ROLE_KEYWORD.test(n) ? `《${n}》` : n;
}

function formatCredits(rmap: Record<string, string[]>): string {
    return Object.entries(reverseRecord(rmap))
        .map(([n, rs]) => `${rs.sort().join('、')}：${nameEscape(n)}`).sort()
        .join('\n') + '\n';
}

function reverseRecord<K extends string | number, V extends string | number>(obj: Record<K, V[]>): Record<V, K[]> {
    const d = {} as Record<V, K[]>;
    Object.entries(obj).forEach(([k, vs]) => {
        (vs as V[]).forEach((v) => {
            d[v] = d[v] ?? [];
            d[v].push(k as K);
        });
    });
    return d;
}