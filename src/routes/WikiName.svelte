<script lang="ts">
	import { containsNormalizedName, stripRedundantAlias } from './postprocess';
	import { Match, type ResolvedRelaMap, type StaffMatch } from './disambiguation';
	import {
		resolveArtistUnits,
		resolvePlainStarring,
		shouldJoinStarring
	} from './artistJoiner';
	import { splitCircleCredit } from './circleCredit';
	import type { RelationEntry } from '$lib/importSource/creditReviewRelations';

	interface Props {
		name: string;
		entries: ReadonlyMap<string, RelationEntry>;
	}
	let { name, entries }: Props = $props();

	type Piece = { text: string; id?: number; state?: RelationEntry['state'] };
	const name2staff = $derived.by(() => {
		const map: ResolvedRelaMap = new Map();
		for (const entry of entries.values()) {
			if (entry.state === 'linked' && entry.staff) {
				map.set(entry.name, [entry.staff, Match.OK] as StaffMatch);
			}
		}
		return map;
	});

	function plainEntry(name: string): RelationEntry | undefined {
		return entries.get(name);
	}
	function representedName(name: string): Piece[] {
		const entry = plainEntry(name);
		const display = stripRedundantAlias(name);
		if (!entry || entry.state !== 'linked' || !entry.staff) {
			return [{ text: display, state: entry?.state ?? 'none' }];
		}
		const staff = entry.staff;
		if (containsNormalizedName(display, staff.name)) {
			const at = display.toLowerCase().indexOf(staff.name.toLowerCase());
			if (at >= 0) {
				return [
					...(at > 0 ? [{ text: display.slice(0, at) }] : []),
					{ text: display.slice(at, at + staff.name.length), id: staff.id, state: 'linked' },
					...(at + staff.name.length < display.length
						? [{ text: display.slice(at + staff.name.length) }]
						: [])
				];
			}
			return [{ text: display, id: staff.id, state: 'linked' }];
		}
		return [
			{ text: display },
			{ text: ' (' },
			{ text: staff.name, id: staff.id, state: 'linked' },
			{ text: ')' }
		];
	}
	function representedParts(name: string, allowComposed = true): Piece[] {
		const atCircle = splitCircleCredit(name);
		if (atCircle) {
			return [
				...representedParts(atCircle.name, allowComposed),
				{ text: atCircle.suffix, state: plainEntry(atCircle.name)?.state }
			];
		}
		if (!allowComposed) {
			const list = resolveArtistUnits(name, name2staff, shouldJoinStarring(name));
			if (!list) return representedName(name);
			return list.flatMap((unit, i) => [
				...(i > 0 ? [{ text: '、', state: plainEntry(unit.text)?.state }] : []),
				...representedName(unit.text)
			]);
		}
		const starring = resolvePlainStarring(name);
		if (starring) {
			return [
				{ text: starring.character },
				{ text: ' starring ' },
				...representedName(starring.cv)
			];
		}
		const units = resolveArtistUnits(name, name2staff, shouldJoinStarring(name));
		if (units) {
			return units.flatMap((unit, i) => [
				...(i > 0 ? [{ text: unit.joiner }] : []),
				...representedName(unit.text)
			]);
		}
		return representedName(name);
	}
	const pieces = $derived(representedParts(name));
</script>

{#each pieces as piece}{#if piece.id != null}<a
			href={`https://bgm.tv/person/${piece.id}`}
			target="_blank"
			rel="noopener noreferrer"
			class="text-bgm-teal underline decoration-from-font underline-offset-2 hover:no-underline"
			>{piece.text}</a
		>{:else}<span
			class={piece.state === 'conflict'
				? 'text-[#C45B72] font-medium'
				: piece.state === 'none'
					? 'text-[#D2647D]'
					: piece.state === 'removed'
						? 'text-bgm-grey'
						: 'text-[#393236]'}>{piece.text}</span
		>{/if}{/each}