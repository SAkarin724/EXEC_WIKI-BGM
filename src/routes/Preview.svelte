<script lang="ts">
	import { Release, Role, containsNormalizedName, stripRedundantAlias } from './postprocess';
	import { Match, type ResolvedRelaMap } from './disambiguation';
	import { resolveArtistUnits, resolvePlainStarring, shouldJoinStarring } from './artistJoiner';
	import { splitCircleCredit } from './circleCredit';
	import { groupMemberSegments, splitGroupMembers } from './groupCredit';
	import { orderedEntries } from '$lib/bangumiUtils';
	import { secondsToTrackDuration } from '$lib/importSource/common';

	interface PreviewProps {
		release: Readonly<Release>;
		name2staff: ResolvedRelaMap;
		onTrackClick?: (disc: number, track: number) => void;
		class?: string;
	}
	let { release, name2staff, onTrackClick, class: class_ = '', ...rest }: PreviewProps = $props();

	let [creditTopMerged, creditMerged] = $derived.by(() => {
		const [creditTop, credit] = release.intoTrackSummary();
		return [
			mergeKeys(orderedEntries(creditTop), (ps) => ps.join('、')),
			credit.map((dc) => dc.map((tc) => mergeKeys(orderedEntries(tc), (ps) => ps.join('、'))))
		];
	});

	/// Merge keys with the same value
	function mergeKeys<V>(objEntries: [string, V][], keyFn: (v: V) => string): [string, V][] {
		const d = objEntries.reduce(
			(acc, [k, v]) => {
				const sk = keyFn(v);
				acc[sk] = [sk in acc ? acc[sk][0] + '、' + k : k, v];
				return acc;
			},
			{} as { [sk: string]: [string, V] }
		);
		return Object.entries(d).map(([sk, kv]) => kv);
	}

	interface NameInfo {
		name: string;
		link?: { id: number; name: string };
		/** 主名就在名字里时，把名字里的主名那一段单独标出来（渲成链接） */
		inline?: { before: string; alias: string; after: string };
		/** 主名在名字里但定位不到片段（全半角差异等）时，只显示名字、不显示链接名 */
		showLinkName?: boolean;
		isConflict: boolean;
		character?: { name: string; cvMarker: string };
	}
	function representName(name: string): NameInfo {
		const match = name2staff.get(name);
		const [staff, m] = match ?? [undefined, Match.None];
		// 去掉名字末尾已经包含在名字里的冗余别名标注（与 Infobox 的产物保持一致）
		const display = stripRedundantAlias(name);
		const r: NameInfo = { name: display, isConflict: m === Match.Conflict };

		if (m !== Match.None && m !== Match.Conflict) {
			r.link = { id: staff.id, name: staff.name };

			// 主名已经出现在名字里（ぐぅせぇguse / Masahiro "Godspeed" Aoki）：
			// 不再显示冗余的 `名字 (主名)`，而是把名字里的主名那一段直接渲成链接
			// ——这也正是 bgm 用它关联该人物的方式。
			if (containsNormalizedName(display, staff.name)) {
				const at = display.toLowerCase().indexOf(staff.name.toLowerCase());

				if (at >= 0) {
					r.inline = {
						before: display.slice(0, at),
						alias: display.slice(at, at + staff.name.length),
						after: display.slice(at + staff.name.length)
					};
					r.name = '';
				} else {
					r.showLinkName = false;
				}
			}
		}

		const char = release.name2character.get(name);
		if (char) {
			r.character = { name: char[1], cvMarker: char[0] };
		}
		return r;
	}

	/**
	 * 连接词 / 角色写法拆成多段，让每个已关联的人物各自带链接。
	 * 复合名字整体在解析池里查不到，只按整条渲染会导致单元有链接却补不上 href。
	 * 返回 null 表示不是这类写法，按整条名字渲染。
	 */
	function representParts(name: string, allowComposed = true): (NameInfo | string)[] | null {
		// 组合写法（`La prière (棗いつき, nayuta)`）：组合名纯文本，成员逐个渲染（可带链接）
		const group = splitGroupMembers(name);
		if (group) {
			return [
				group.head,
				group.open,
				...groupMemberSegments(group).map(({ raw, member }) => (member ? representName(member) : raw)),
				group.close
			];
		}

		// 团体标注（`早餐 @A8RECORDS`）：`@` 左边按普通名字渲染（可带链接），
		// `@团体` 原样显示；和 starring 一样不受艺术家开关影响
		const atCircle = splitCircleCredit(name);
		if (atCircle) {
			const head = representParts(atCircle.name, allowComposed) ?? [representName(atCircle.name)];
			return [...head, atCircle.suffix];
		}

		// 艺术家开关关掉时：回退成普通多名并列（`MK、Kanae Asaba (浅場佳苗)`），
		// 即不再用连接词写法，但名字照样按单元拆开渲染
		if (!allowComposed) {
			const list = resolveArtistUnits(name, name2staff, shouldJoinStarring(name));
			if (!list) return null;
			return list.flatMap((u, i) => [...(i > 0 ? ['、'] : []), representName(u.text)]);
		}

		// 角色曲老写法：角色不是人物（一律不链接），只有声优链接
		const starring = resolvePlainStarring(name);
		if (starring) {
			return [
				{ name: starring.character, isConflict: false },
				' starring ',
				representName(starring.cv)
			];
		}

		// 连接词写法（`A feat. B` / `A & B` / `A × B`，以及角色名里混进连接词的
		// 角色曲写法）：连接词按原样显示，单元各自链接
		const units = resolveArtistUnits(name, name2staff, shouldJoinStarring(name));
		if (!units) return null;

		return units.flatMap((unit, i) => [
			...(i > 0 ? [unit.joiner] : []),
			representName(unit.text)
		]);
	}
</script>

{#snippet formattedName(ni: NameInfo)}
	{#if ni.character}{ni.character.name}(CV{ni.character.cvMarker}{/if}<!--
 -->{#if ni.isConflict}
		<span class="text-bgm-pink">{ni.name}</span>
	{:else if ni.link}
		{#if ni.inline}
			{ni.inline.before}<a href="https://bgm.tv/person/{ni.link.id}">{ni.inline.alias}</a
			>{ni.inline.after}
		{:else if !ni.name}
			<a href="https://bgm.tv/person/{ni.link.id}">{ni.link.name}</a>
		{:else if ni.showLinkName === false}
			<a href="https://bgm.tv/person/{ni.link.id}">{ni.name}</a>
		{:else}
			{ni.name} (<a href="https://bgm.tv/person/{ni.link.id}">{ni.link.name}</a>)
		{/if}
	{:else}
		{ni.name}
	{/if}<!--
 -->{#if ni.character}){/if}
{/snippet}

{#snippet formattedCredit(name: string, allowComposed: boolean = true)}
	{@const parts = representParts(name, allowComposed)}
	{#if parts}
		{#each parts as part}
			{#if typeof part === 'string'}{part}{:else}{@render formattedName(part)}{/if}
		{/each}
	{:else}
		{@render formattedName(representName(name))}
	{/if}
{/snippet}

{#snippet formattedCredits(c: [string, string[]][])}
	{#each c as [roleID, staffs]}
		{#if roleID}
			<div class="font-size-xs">
				<span class="color-bgm-darkgrey">&#x3000;&#x3000;&#x3000;&#x3000;{roleID}：</span
				>{#each staffs as name, i}
					{@render formattedCredit(name, roleID === Role.V ? release.useArtistJoiner : true)}{i ===
					staffs.length - 1
						? ''
						: '、'}
				{/each}
			</div>
		{/if}
	{/each}
{/snippet}

<div
	{...rest}
	class="min-w-85 max-w-180 ml-4 my-2.8 {class_} border-b-solid border-[#efefef] border-3"
>
	{#if release.tracks.length > 0 && release.tracks[0].length > 0}
		<div class="py-2 px-1">
			{@render formattedCredits(creditTopMerged)}
		</div>
		{#each release.tracks as disc, i}
			<div class="p-1 font-size-xs color-bgm-grey border-b-solid border-1 border-color-gray">
				Disc {i + 1}
			</div>
			{#each disc as track, j}
				<div class={'py-2 px-1 ' + (j % 2 !== 0 ? 'bg-bgm-lightgrey' : '')}>
					<div class="font-size-sm break-words hyphens-auto flex items-baseline justify-between gap-2">
						<div class="min-w-0">
							{j + 1}
							<span
								role="button"
								tabindex="0"
								class="cursor-pointer hover:text-bgm-teal"
								title="点击定位到输入框"
								onclick={() => onTrackClick?.(i, j)}
								onkeydown={(e) => {
									if (e.key === 'Enter' || e.key === ' ') {
										e.preventDefault();
										onTrackClick?.(i, j);
									}
								}}
							>{track.title}</span>
							{#if track.comment}
								<span class="font-size-xs color-bgm-darkgrey">/ {track.comment}</span>
							{/if}
						</div>
						{#if track.duration}
							<span class="font-size-xs color-bgm-darkgrey shrink-0 tabular-nums">
								{secondsToTrackDuration(track.duration)}
							</span>
						{/if}
					</div>
					{@render formattedCredits(creditMerged[i][j])}
				</div>
			{/each}
		{/each}
	{:else}
		<div class="flex flex-col h-full">
			<div class="text-[6em] color-[#F0919933] font-serif mx-auto">空</div>
			<svg
				height="150"
				class="mt-auto"
				viewBox="0 0 145 145"
				fill="none"
				xmlns="http://www.w3.org/2000/svg"
			>
				<mask
					id="mask0_1_16"
					style="mask-type:alpha"
					maskUnits="userSpaceOnUse"
					x="0"
					y="0"
					width="145"
					height="145"
				>
					<path
						d="M137 0H8C3.58172 0 0 3.58172 0 8V137C0 141.418 3.58172 145 8 145H137C141.418 145 145 141.418 145 137V8C145 3.58172 141.418 0 137 0Z"
						fill="#C4C4C4"
					/>
				</mask>
				<g mask="url(#mask0_1_16)">
					<path
						fill-rule="evenodd"
						clip-rule="evenodd"
						d="M85.803 38.7817C85.803 38.7817 73.5 34.332 61.197 38.7817C61.197 38.7817 62.0758 40.5616 62.9545 46.3463C61.197 40.5616 49.7727 20.9828 35.7121 12.0833C35.7121 42.5005 50.879 49.3166 53.38 50.2338L45.8182 47.6812C35.7121 50.351 22.9697 83.2791 15.5 152.25L55.9242 152.096C55.9242 152.096 55.9242 128.666 68.2272 128.666V123.772C68.2272 123.772 51.0909 123.772 46.2575 111.312L46.7234 139.791C44.9394 128.666 44.9394 108.198 44.9394 108.198C44.9394 107.916 44.9369 107.563 44.934 107.146C44.8821 99.6739 44.6875 71.6845 55.9242 63.2553C50.4318 69.7074 49.3333 83.2791 49.3333 83.2791C50.4318 85.9489 54.3863 86.6164 54.3863 86.6164C54.3863 86.6164 55.2651 83.0566 57.6818 80.1643C57.6818 80.1643 57.0227 89.9537 71.7424 89.9537C71.7424 89.9537 70.4242 86.8389 71.303 83.7241C71.303 83.7241 73.9394 88.6188 81.4091 88.1738C81.4091 88.1738 82.9469 85.504 82.7272 83.2791C82.7272 83.2791 85.5833 86.6164 90.6363 86.8389C90.6363 86.8389 91.0757 84.3915 91.0757 82.3891C91.0757 82.3891 93.9318 86.6164 98.5454 86.6164C97.8863 77.7169 95.0303 70.8198 91.0757 63.2553C102.141 74.4611 102.096 93.1011 102.064 106.191C102.062 106.876 102.061 107.545 102.061 108.198C102.061 108.198 102.061 128.666 100.303 139.791L100.742 111.312C95.909 123.772 78.7727 123.772 78.7727 123.772V128.666C91.0757 128.666 91.0757 152.25 91.0757 152.25H131.5C124.03 83.2791 111.288 50.351 101.182 47.6812L93.7731 50.1821C96.6821 49.0938 111.288 42.1329 111.288 12.0833C97.2273 20.9828 85.803 40.5616 83.6061 46.3463C84.9242 40.5616 85.803 38.7817 85.803 38.7817ZM93.2727 50.351C93.2727 50.351 93.4514 50.3025 93.7731 50.1821L93.2727 50.351ZM53.7273 50.351L53.38 50.2338C53.6048 50.3162 53.7273 50.351 53.7273 50.351Z"
						fill="#F0919933"
					/>
					<path
						d="M96 99.5C96 103.366 92.866 106.5 89 106.5C85.134 106.5 82 103.366 82 99.5C82 95.634 85.134 92.5 89 92.5C92.866 92.5 96 95.634 96 99.5Z"
						stroke="#F0919933"
						stroke-width="3"
					/>
					<circle cx="56.5" cy="99.5" r="7" stroke="#F0919933" stroke-width="3" />
				</g>
			</svg>
		</div>
	{/if}
</div>
