<script lang="ts">
	import 'uno.css';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { onDestroy, onMount, untrack } from 'svelte';

	import TrackInfo from './TrackInfo.svelte';
	import InfoBox, * as infoBox from './InfoBox.svelte';
	import Preview from './Preview.svelte';
	import Gallery from './Gallery.svelte';
	import { type RawRelease } from './lang-rkgk.ts';
	import { Release, Role } from './postprocess.ts';
	import { resolveRelaMap } from './disambiguation.ts';
	import { buildSelectivePatch } from './patchExport.ts';

	import Header from '$lib/Header.svelte';
	import Settings, { defaultSettings } from './Settings.svelte';
	import Button from './Button.svelte';
	import LongpressButton from './LongpressButton.svelte';
	import Toast, { toast } from './Toast.svelte';
	import Scenario from '$lib/vn/Scenario.svelte';
	import ImportDialog from './ImportDialog.svelte';
	import TrackListPaste from './TrackListPaste.svelte';
	import SubmitDialog from './SubmitDialog.svelte';
	import ConfirmationDialog from '$lib/ConfirmationDialog.svelte';
	import Dialog from '$lib/Dialog.svelte';
	import Title from './Title.svelte';
	import Cover from './Cover.svelte';
	import SubjectRelations from './SubjectRelations.svelte';
	import { processCoverImage, type ProcessedCover } from './coverImage.ts';
	import { pushState, type ContentState } from './History.svelte';
	import { type BGMSession, refreshSession } from '$lib/bangumiSession';
	import { importPersonCreated, importRelaHistory, importPersonBatch } from './relaDB.ts';
	import { getUserNickname } from '$lib/client.ts';
	import { Bangumi } from '$lib/importSource/bangumi';
	import { getRandomTip } from './dailyTips.ts';
	import {
		type Release as InfoRelease,
		writeTrackInfo,
		fromFormalRelease
	} from './trackInfoWriter.ts';
	import { localStorage$state } from './utils.svelte.ts';
	import { durationValueForTracks, type TrackInfoWriteOptions } from '$lib/importSource/common';
	import { toExportedSubjectRelation, type RelatedSubjectItem } from '$lib/subjectRelationTypes';

	interface EditorProps {
		/** 指定条目时自动导入；null 表示地址中的条目 ID 无效，未传则保持普通编辑模式。 */
		autoSubjectId?: number | null;
	}
	let { autoSubjectId }: EditorProps = $props();

	const associableFields = new Set(Object.values(Role).slice(1));
	const reactiveFields = new Set([...associableFields, '碟片数量']);

	let currentRawRelease: Readonly<RawRelease> = $state.raw({ credits: [], discs: [] });
	let currentRelease: Readonly<Release> = $state.raw(new Release());
	/**
	 * 导入源写入的曲目信息解析时，保留 `(Dash Sound)` 这类纯文本团体标注。
	 * 这不是用户手输的文本，而是 Patch / 第三方数据里的原始内容，
	 * 不应受「去除人名后括号内的社团名」设置影响；下一次手输仍按设置解析。
	 */
	let preserveCircleParenthesesOnNextParse = false;
	let dupResolution = $state(new SvelteMap<string, number>());
	let dupResolutionEntries = $derived(Array.from(dupResolution.entries()));
	// Creators whose bgm relation was manually removed (clicked away in the Gallery).
	// They are excluded from the resolved name2staff, so they no longer produce
	// submit data / relation entries; their names are still written to the patch
	// (and the infobox) as plain text, just without a person ref / alias hint.
	let removedRela = $state(new SvelteSet<string>());
	let filteredRelaMap = $derived(
		new Map(Array.from(currentRelease.relaMap.entries()).filter(([name]) => !removedRela.has(name)))
	);
	let name2staff = $derived(resolveRelaMap(filteredRelaMap, dupResolutionEntries));
	// Locate command sent to the track-info editor when a track title is clicked
	// in the preview. `seq` bumps so repeated clicks on the same line re-trigger.
	let trackLocate = $state<{ line: number; seq: number } | null>(null);
	function onTrackClick(disc: number, track: number) {
		const tr = currentRelease.tracks[disc]?.[track];
		if (!tr?.line) return;
		trackLocate = { line: tr.line, seq: (trackLocate?.seq ?? 0) + 1 };
	}
	// Display names of the custom roles currently synced into the infobox.
	// Used so that deleting / renaming a custom role only removes its own row
	// from the infobox while preserving every other (manually added) field.
	let syncedCustomRows = $state(new Set<string>());
	let pendingInfoBoxReset: ReturnType<typeof setTimeout> | null = null;
	let lastDurationSignature = '';
	// 只有曲目曾提供过时长，才由曲目同步负责清空播放时长；无时长的导入不碰模板值。
	let durationSyncedFromTracks = false;

	function resetDurationSync() {
		lastDurationSignature = '';
		durationSyncedFromTracks = false;
	}

	function cancelPendingInfoBoxReset() {
		if (pendingInfoBoxReset !== null) {
			clearTimeout(pendingInfoBoxReset);
			pendingInfoBoxReset = null;
		}
	}

	function currentContentState(): ContentState {
		return $state.snapshot({
			sid: sidState.val,
			title: titleState.val,
			metaTags: metaTagsState.val,
			infoBox: infoBox.exportText(),
			trackInfo: trackInfoState.val,
			desc: descState.val,
			infoBoxCreditsLocked: infoBoxCreditsLocked.val
		});
	}

	function resetDraftState(resetInfoBox = true) {
		setState(undefined, { resetInfoBox });
		coverState = null;
		setSubjectRelationsFromEditor([]);
		// 长按清空/替换导入时通知关联条目侧栏复位搜索、结果、折叠与输入状态。
		subjectRelationsReset += 1;
		dupResolution.clear();
		removedRela.clear();
	}
	/** Bangumi 导入的一次性关联整体替换当前草稿的选择，不与旧关联合并。 */
	function setSubjectRelationsFromEditor(items: RelatedSubjectItem[]) {
		subjectRelations = items.map((item) => ({ ...item }));
	}

	function clear() {
		pushState(currentContentState());
		resetDraftState();
		setTimeout(() => {
			toast(`<b>嗯……？</b><br/>${getRandomTip()}`, { duration: 8000 });
		}, 400);
	}
	/** 曲目表里的时长一律写成 `mm:ss`；超过 60 分钟时分钟数继续累加（如 `75:30`）。 */
	function secondsToMMSS(seconds: number): string {
		const total = Math.max(0, Math.round(seconds));
		const m = Math.floor(total / 60);
		const s = total % 60;
		return [m, s].map((v) => String(v).padStart(2, '0')).join(':');
	}
	/**
	 * 曲目表管道文本：光盘|曲目|原文标题|简体中文标题|时长。
	 * 不输出表头行：曲目表识别会把含 `|` 的每一行都当数据解析。
	 */
	function buildTrackTable(release: Readonly<Release>): string {
		return release.tracks
			.flatMap((disc, i) =>
				disc.map(
					(tr, j) =>
						`${i + 1}|${j + 1}|${tr.title}|${tr.comment}|${tr.duration ? secondsToMMSS(tr.duration) : ''}`
				)
			)
			.join('\n');
	}
	/**
	 * 「导出曲目列表」的纯文本：多碟时每碟前写 `DISC N`，单碟直接输出曲目行。
	 * 曲目号按碟重新从 01 起；没有时长的曲目只写曲目号与曲名。
	 * 多碟时碟与碟之间空一行，方便肉眼分段。
	 */
	function buildTrackListText(release: Readonly<Release>): string {
		const multiDisc = release.tracks.length > 1;
		const blocks = release.tracks.map((disc, i) => {
			const lines = disc.map((tr, j) => {
				const duration = tr.duration ? ` ${secondsToMMSS(tr.duration)}` : '';
				return `${String(j + 1).padStart(2, '0')} ${tr.title}${duration}`;
			});
			return (multiDisc ? [`DISC ${i + 1}`, ...lines] : lines).join('\n');
		});
		return blocks.join(multiDisc ? '\n\n' : '\n');
	}
	// `includeCover` 只有「极速打包带走」会传 true：普通打包与二连击是给已有条目
	// 编辑用的，不需要几 MB 的封面 base64 挤进剪贴板。
	function marshal(includeCover = true) {
		infoBox.storeRecentCombo(metaTagsState.val, metaTagsRecentCombosState);
		const trackList = currentRelease.tracks.map((disc) => disc.map((tr) => tr.title).join('\n'));
		const trackTable = buildTrackTable(currentRelease);
		const relaTable = currentRelease
			.intoCreatorSummary(name2staff)
			.map(([bid, rt]) => {
				// filted custom role from relaTable
				const filteredRt = rt.filter(([r]) => !r.startsWith('custom-'));
				if (filteredRt.length === 0) return null;
				return `https://bgm.tv/person/${bid}  ${filteredRt.map(([r, pn]) => (pn ? `${r}#${pn}` : r)).join('  ')}`;
			})
			.filter(line => line !== null)
			.join('\n');
		return {
			sid: sidState.val,
			title: titleState.val,
			infoBox: infoBox.exportText(),
			description: descState.val,
			metaTags: metaTagsState.val,
			trackList: trackList.length > 1 ? trackList : trackList[0],
			trackTable,
			relaTable,
			subjectRelations: subjectRelations.map(toExportedSubjectRelation),
			...(includeCover && coverState ? { cover: coverState.dataUrl } : {})
		};
	}
	async function copyPackToClipboard(includeCover = false) {
		// 只有「极速打包带走」带封面；普通打包、二连击和成功提示里的新按钮
		// 都不带，免得几 MB 的封面 base64 白占剪贴板。
		const data: Record<string, unknown> = marshal(includeCover);
		// Ported from the userscript's `patchExportedJsonString`: attach the
		// computed patch + policy so the clipboard JSON can be applied directly.
		const useFullPatch = settingsState.val.defaultFullPatch;
		const { patchText, patchContent } = buildSelectivePatch(
			currentRelease,
			name2staff,
			useFullPatch
		);
		if (patchText) {
			data.patch = patchText;
			data.patchPolicy = useFullPatch ? 'full' : 'selective';
			// 结构化 content：站内脚本可以直接把它提交给 repo，不必再解析 patch 文本。
			// patch / patchPolicy 依旧保留，方便回退与后续修改。
			// 新条目的 sid 是 0，这时不带 subjectId，交给站内脚本按实际条目补上。
			data.patch_content = { ...patchContent, subjectId: sidState.val || undefined };
		} else {
			data.patch = '';
			data.patchPolicy = 'none';
		}
		await navigator.clipboard.writeText(JSON.stringify(data));
	}
	async function pack() {
		// Snapshot the modifier-driven intent up front: the clipboard write is
		// awaited and the user may release the keys before it resolves.
		const relaOnly = shouldPackRelaOnly;
		const fastPack = shouldFastPack;
		const thenOpen = shouldPackThenOpen;
		if (relaOnly) {
			await navigator.clipboard.writeText(marshal(false).relaTable as string);
		} else {
			await copyPackToClipboard(fastPack);
		}
		toast('已复制到剪贴板');
		if (fastPack) {
			// "极速打包带走" (Ctrl+Shift): open the new-subject page right away
			// instead of taking the 700ms two-hit-combo pause.
			window.open('https://bgm.tv/new_subject/3');
		} else if (thenOpen) {
			setTimeout(() => window.open('https://bgm.tv/new_subject/3'), 700);
		}
	}
	// Copy a selective (or full, with Shift) patch generated from the current
	// Release, ported from the "Staff Tag Fix" userscript. With Alt held, copy
	// the track table instead; with Alt+Shift, the plain track list.
	async function copyPatch() {
		// Snapshot the modifier intent before the awaited clipboard write: the
		// user may release Alt/Shift while the write is still in flight.
		if (useAltShiftOnCopy) {
			const trackList = buildTrackListText(currentRelease);
			if (!trackList) {
				toast('当前没有可复制的曲目', { alert: true });
				return;
			}
			await navigator.clipboard.writeText(trackList);
			toast('已复制曲目列表到剪贴板');
			return;
		}
		if (useAltOnCopy) {
			const trackTable = buildTrackTable(currentRelease);
			if (!trackTable) {
				toast('当前没有可复制的曲目', { alert: true });
				return;
			}
			await navigator.clipboard.writeText(trackTable);
			toast('已复制曲目表到剪贴板');
			return;
		}
		const useFullPatch = useShiftOnCopy;
		const { patchText } = buildSelectivePatch(currentRelease, name2staff, useFullPatch);
		if (!patchText) {
			toast('当前没有符合条件的 Patch', { alert: true });
			return;
		}
		await navigator.clipboard.writeText(patchText);
		toast(useFullPatch ? '已复制全部 Patch' : '已复制 Patch 到剪贴板');
	}
	function setState(
		s: ContentState = {
			sid: 0,
			title: '',
			metaTags: '',
			infoBox: settingsState.val.newInfoBox,
			trackInfo: '',
			desc: '',
			infoBoxCreditsLocked: false
		},
		{ resetInfoBox = true }: { resetInfoBox?: boolean } = {}
	) {
		sidState.val = s.sid;
		titleState.val = s.title;
		// For a brand-new entry (no metaTags given), carry over the global default tags
		// configured in Settings so you don't have to re-pick them every time.
		metaTagsState.val = s.metaTags || settingsState.val.metaTags || '';
		trackInfoState.val = s.trackInfo;
		cancelPendingInfoBoxReset();
		if (resetInfoBox) {
			pendingInfoBoxReset = setTimeout(() => {
				pendingInfoBoxReset = null;
				// workaround: clear infobox after the infobox edit triggered by trackinfo clear
				infoBox.reset(s.infoBox);
			}, 10);
		}
		descState.val = s.desc;
		infoBoxCreditsLocked.val = s.infoBoxCreditsLocked ?? false;
		resetDurationSync();
	}

	let releaseParseSeq = 0;

	function onUpdate(release: RawRelease) {
		currentRawRelease = release;
	}
	$effect(() => {
		// Update currentRelease (for Preview) whenever currentRawRelease or settingsState changes
		const rawRelease = currentRawRelease;
		const options = preserveCircleParenthesesOnNextParse
			? { ...settingsState.val, shouldCleanCircleParentheses: false }
			: settingsState.val;
		// 只在启动任务时消费；较早的解析稍后完成，不能影响后续任务。
		preserveCircleParenthesesOnNextParse = false;
		const seq = ++releaseParseSeq;
		Release.fromRawRelease(rawRelease, options).then(
			(release) => {
				if (seq !== releaseParseSeq) return;
				currentRelease = release;
			},
			(error) => {
				if (seq !== releaseParseSeq) return;
				// 失败后不保留上一版预览，避免旧曲目被当成当前输入导出或提交。
				currentRelease = new Release();
				toast(`曲目解析失败：${error instanceof Error ? error.message : String(error)}`, { alert: true });
			}
		);
	});
	$effect(() => {
		// Update infoBoxState whenever currentRelease or dupResolution changes
		const creditsLocked = infoBoxCreditsLocked.val;
		const summary: [string, string][] = currentRelease
			.intoRoleSummary(name2staff)
			.map(([roleID, creators]) => [roleID, creators.join('、')]);
		const nDiscs = currentRelease.tracks.length;
		if (creditsLocked) {
			// 播放时长和碟片数量是曲目结构信息，不属于 credits，锁定时照常同步。
			untrack(() => {
				if (nDiscs > 1) infoBox.editField('碟片数量', nDiscs.toString());
			});
			return;
		}
		if (nDiscs > 1) summary.push(['碟片数量', nDiscs.toString()]);
		const customNames = new Set(
			Object.keys(currentRelease.credits)
				.filter((r) => r.startsWith('custom-'))
				.map((r) => r.slice(7))
		);
		const previousCustomRows = untrack(() => syncedCustomRows);
		untrack(() => {
			infoBox.edit(summary, reactiveFields, previousCustomRows);
			syncedCustomRows = customNames;
		});
	});
	$effect(() => {
		// 每次实际编辑曲目后都按已知时长重算；不能因暂时缺一首时长而保留旧的完整合计。
		const value = durationValueForTracks(currentRelease.tracks);
		if (value !== null) {
			durationSyncedFromTracks = true;
			const signature = JSON.stringify(value);
			if (signature === lastDurationSignature) return;
			lastDurationSignature = signature;
			infoBox.editField('播放时长', value);
			return;
		}
		lastDurationSignature = '';
		if (!durationSyncedFromTracks) return;
		durationSyncedFromTracks = false;
		infoBox.editField('播放时长', '');
	});

	let settingsState = localStorage$state('settings', defaultSettings);
	let sidState = localStorage$state('sid', 0);
	let titleState = localStorage$state('title', '');
	let metaTagsState = localStorage$state('metaTags', '');
	// Shared "recently used tag combos" store, keyed by subject type.
	// Used by both the in-infobox MetaTag and the global one in Settings.
	let metaTagsRecentCombosState = localStorage$state(
		'metaTagsRecentCombos',
		{} as Record<string, string[][]>
	);
	let infoBoxState = localStorage$state(
		'infoBox',
		infoBox.toArrayWikiString(settingsState.val.newInfoBox)
	);
	let descState = localStorage$state('desc', '');
	let trackInfoState = localStorage$state('trackInfo', '');
	let infoBoxCreditsLocked = localStorage$state('infoBoxCreditsLocked', false);
	// Cover image for the entry being packed. Kept in memory only (it can be
	// several MB) and reset by "再来一张", so it never leaks into the next entry.
	let coverState = $state<ProcessedCover | null>(null);
	// 关联条目只存在内存里：不写历史、设置备份或 localStorage 草稿。
	let subjectRelations = $state<RelatedSubjectItem[]>([]);
	let subjectRelationsReset = $state(0);
	let session = localStorage$state<BGMSession>(
		'wiki-write-session',
		{ token: '', expiresAt: 0 },
		{ watch: true }
	);
	let showSettings = $state(false);
	let showRelaDB = $state(false);
	let showImportDialog = $state(false);
	let showSubmitDialog = $state(false);
	let reviewActive = $state(false);
	let relationRevision = $state(0);

	function commitReviewRelations(relations: {
		removed: string[];
		dupResolution: [string, number][];
	}) {
		removedRela.clear();
		for (const name of relations.removed) removedRela.add(name);
		dupResolution.clear();
		for (const [name, index] of relations.dupResolution) dupResolution.set(name, index);
	}
	let showTour = $state(settingsState.val.bgmUID === '');

	let optMode = $state(false);
	let shiftMode = $state(false);
	let ctrlMode = $state(false);
	let hoverPackBtn = $state(false);
	let hoverCopyPatchBtn = $state(false);
	let shouldPackRelaOnly = $derived(hoverPackBtn && optMode);
	// "极速打包带走" (Ctrl+Shift while hovering the pack button): copy the full
	// payload and open the new-subject page immediately, without the 700ms wait.
	let shouldFastPack = $derived(hoverPackBtn && ctrlMode && shiftMode && !shouldPackRelaOnly);
	// "仅复制关联" must stay true to its label: never open the new-subject
	// page when the pack copies only the relation table.
	let shouldPackThenOpen = $derived(
		!shouldPackRelaOnly &&
			(hoverPackBtn && shiftMode) !== settingsState.val.defaultOpenBGMNewAfterPack
	);
	// Like the pack button, Shift only takes effect once the mouse is over
	// the "复制 Patch" button (hover), not from the bare key press alone.
	let useShiftOnCopy = $derived(hoverCopyPatchBtn && shiftMode);
	// Alt + hover switches the same button to copying the track table.
	// Alt+Shift goes one step further and exports the plain track list
	// (`DISC N` / `01 曲名 mm:ss`), so Alt alone must not swallow it.
	let useAltShiftOnCopy = $derived(hoverCopyPatchBtn && optMode && shiftMode);
	let useAltOnCopy = $derived(hoverCopyPatchBtn && optMode && !shiftMode);

	// Re-derive the modifier state from a live event instead of toggling it on
	// individual keyup/keydown. A swallowed keyup (Alt+Tab, IME input-mode
	// switch, window blur) used to leave the state stuck on, so merely
	// hovering the pack button wrongly showed "仅复制关联".
	function syncModifiers(e: KeyboardEvent | MouseEvent) {
		optMode = e.altKey;
		shiftMode = e.shiftKey;
		ctrlMode = e.ctrlKey || e.metaKey;
	}

	const editor = {
		associableFields,
		editTitleIntro: (title: string, intro: string) => {
			if (title) titleState.val = title;
			if (intro) descState.val = intro;
		},
		setTrackInfo: (
			info: InfoRelease,
			style: 'parts' | 'tracks' | 'import' | 'default' = 'default',
			options?: TrackInfoWriteOptions
		) => {
			preserveCircleParenthesesOnNextParse = true;
			resetDurationSync();
			trackInfoState.val = writeTrackInfo(info, style, options);
		},
		setTrackInfoText: (text: string) => {
			preserveCircleParenthesesOnNextParse = true;
			resetDurationSync();
			trackInfoState.val = text;
		},
		setInfoBox: (content: string, override: boolean) => {
			if (override) {
				infoBox.reset(content);
				infoBox.merge('');
			} else {
				infoBox.merge(content);
			}
		},
		setInfoBoxRaw: (content: string) => {
			infoBox.replaceRaw(content);
		},
		setInfoBoxCreditsLocked: (locked: boolean) => {
			infoBoxCreditsLocked.val = locked;
		},
		setInfoBoxField: (
			key: string,
			value: string | [string, string][],
			{ editOnly = false } = {}
		): boolean => {
			return infoBox.editField(key, value, { editOnly });
		},
		unlinkInfoBoxField: (key: string) => {
			infoBox.unlinkField(key);
		},
		setMetaTags: (tags: string[]) => {
			metaTagsState.val = tags.join(' ');
		},
		setCover: async (url: string) => {
			const res = await fetch(url, { mode: 'cors' });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const blob = await res.blob();
			if (!blob.type.startsWith('image/')) throw new Error('下载到的不是图片');
			const name = url.split('?')[0].split('/').pop() || 'cover';
			coverState = await processCoverImage(new File([blob], name, { type: blob.type }));
		},
		importRela: async (pids: number[]) => {
			await importPersonBatch(pids);
			settingsState.val = { ...settingsState.val }; // trigger Gallery update
		},
		setSID: (sid: number) => {
			sidState.val = sid;
		},
		pushWarning: (warning: string) => {
			toast(warning, { alert: true });
		},
		setSubjectRelations: (items: RelatedSubjectItem[]) => {
			setSubjectRelationsFromEditor(items);
		},
		done: () => {
			showImportDialog = false;
		}
	};

	type AutoImportStatusKind = 'idle' | 'loading' | 'success' | 'skipped' | 'error';
	let initialized = $state(false);
	let autoImportStatus = $state<{ kind: AutoImportStatusKind; message: string }>({
		kind: 'idle',
		message: ''
	});
	let autoImporting = $state(false);
	let importedSubjectId = $state<number | null>(null);
	let autoEditBusy = $state(false);
	let overwritePrompt = $state.raw<{
		sid: number;
		title: string;
		resolve: (ok: boolean) => void;
	} | null>(null);
	let overwritePromptShow = $state(false);
	let autoImportSeq = 0;
	let lastAutoSubjectId: number | null | undefined = undefined;

	function hasDraft(): boolean {
		return Boolean(
			sidState.val ||
				titleState.val.trim() ||
				descState.val.trim() ||
				trackInfoState.val.trim() ||
				metaTagsState.val.trim() ||
				coverState ||
				subjectRelations.length > 0 ||
				infoBox.differsFrom(settingsState.val.newInfoBox)
		);
	}

	function askOverwrite(sid: number): Promise<boolean> {
		return new Promise((resolve) => {
			overwritePrompt = { sid, title: titleState.val, resolve };
			overwritePromptShow = true;
		});
	}

	function answerOverwrite(ok: boolean) {
		const prompt = overwritePrompt;
		overwritePromptShow = false;
		overwritePrompt = null;
		prompt?.resolve(ok);
	}

	$effect(() => {
		// 点击遮罩关闭对话框时也按「保留草稿」处理，避免导入流程一直等待。
		if (!overwritePromptShow && overwritePrompt) {
			answerOverwrite(false);
		}
	});

	async function runAutoImport(sid: number, force = false) {
		const seq = ++autoImportSeq;
		importedSubjectId = null;
		if (overwritePrompt) answerOverwrite(false);
		if (!Number.isInteger(sid) || sid <= 0) {
			autoImportStatus = { kind: 'error', message: '地址中的条目 ID 无效。' };
			return;
		}

		const hadDraft = hasDraft();
		if (hadDraft && sidState.val === sid && !force) {
			autoImportStatus = {
				kind: 'skipped',
				message: '当前草稿已属于此条目，已保留；刷新不会覆盖你的修改。'
			};
			return;
		}

		autoImporting = true;
		if (hadDraft) {
			const ok = await askOverwrite(sid);
			if (seq !== autoImportSeq) return;
			if (!ok) {
				autoImporting = false;
				autoImportStatus = { kind: 'skipped', message: '已保留当前草稿，未自动导入。' };
				return;
			}
		}

		autoImportStatus = { kind: 'loading', message: `正在从 Bangumi 导入 /subject/${sid}…` };
		try {
			const source = new Bangumi();
			await source.load(`https://bgm.tv/subject/${sid}`);
			if (seq !== autoImportSeq) return;
			const opts = Object.fromEntries(source.options.map((opt) => [opt.id, opt.default]));
			// 路由入口使用替换导入；原样保留时的 raw 写入不依赖此开关，这里是兜底。
			opts.infoboxOverride = true;
			const prepared = await source.prepare(opts, editor);
			if (seq !== autoImportSeq) return;
			if (!prepared.supported) throw new Error(prepared.message);

			// 若等网络期间才开始编辑，提交前再确认一次，不能直接丢掉刚输入的内容。
			if (!hadDraft && hasDraft()) {
				const ok = await askOverwrite(sid);
				if (seq !== autoImportSeq) return;
				if (!ok) {
					autoImporting = false;
					autoImportStatus = { kind: 'skipped', message: '已保留当前草稿，未自动导入。' };
					return;
				}
			}

			if (hasDraft()) {
				pushState(currentContentState());
				// 目标条目马上会写入自己的 Infobox，不能再用默认模板延时覆盖。
				resetDraftState(false);
			}
			if (seq !== autoImportSeq) return;

			cancelPendingInfoBoxReset();
			source.commit(prepared, opts, editor);
			importedSubjectId = prepared.sid;
			autoImportStatus = {
				kind: 'success',
				message: `已从 Bangumi 导入「${prepared.subjectInfo.name}」。`
			};
		} catch (error) {
			if (seq !== autoImportSeq) return;
			autoImportStatus = {
				kind: 'error',
				message: `自动导入失败：${error instanceof Error ? error.message : String(error)}`
			};
		} finally {
			if (seq === autoImportSeq) autoImporting = false;
		}
	}

	async function packAndOpenEdit() {
		if (autoEditBusy) return;
		const sid = importedSubjectId;
		const seq = autoImportSeq;
		if (autoImportStatus.kind !== 'success' || sid === null || sidState.val !== sid) return;
		autoEditBusy = true;
		let navigated = false;
		try {
			await copyPackToClipboard();
			// 等待写入期间可能已开始重新导入或离开了成功状态，旧结果不能触发跳转。
			if (
				seq !== autoImportSeq ||
				autoImportStatus.kind !== 'success' ||
				importedSubjectId !== sid ||
				sidState.val !== sid
			) {
				return;
			}
			navigated = true;
			window.location.assign(`https://bgm.tv/subject/${sid}/edit_detail`);
		} catch (error) {
			console.error('打包失败：', error);
			toast(
				navigated
					? '无法打开编辑页，当前信息已复制到剪贴板。'
					: '打包失败，未跳转；请允许写入剪贴板后重试。',
				{ alert: true }
			);
		} finally {
			autoEditBusy = false;
		}
	}

	onMount(() => {
		infoBox.init(infoBoxState.val);
		initialized = true;
	});

	onDestroy(() => {
		releaseParseSeq++;
		autoImportSeq++;
		if (overwritePrompt) answerOverwrite(false);
	});

	$effect(() => {
		if (!initialized) return;
		const sid = autoSubjectId;
		if (sid === undefined || lastAutoSubjectId === sid) return;
		lastAutoSubjectId = sid;
		if (sid === null || !Number.isInteger(sid) || sid <= 0) {
			autoImportSeq++;
			autoImporting = false;
			importedSubjectId = null;
			if (overwritePrompt) answerOverwrite(false);
			autoImportStatus = { kind: 'error', message: '地址中的条目 ID 无效。' };
			return;
		}
		untrack(() => {
			void runAutoImport(sid);
		});
	});
</script>

<svelte:window
	onblur={() => {
		// Alt+Tab and focusing the browser menu bar swallow keyup events;
		// clear the latched modifiers so they can't linger with no key held.
		optMode = false;
		shiftMode = false;
		ctrlMode = false;
	}}
/>
<svelte:body
	onkeydown={(e: KeyboardEvent) => {
		syncModifiers(e);
		if (e.key === 'p' && (e.metaKey || e.ctrlKey) && e.shiftKey) {
			showSubmitDialog = true;
			(async () => {
				session.val = await refreshSession(session.val);
			})();
		}
	}}
	onkeyup={syncModifiers}
/>
<Header edgefade>
	<Gallery
		relaMap={currentRelease.relaMap}
		bind:dupResolution
		bind:removedRela
		bind:showRelaDB
		class="h-35"
	/>
</Header>
<main class="w-310 max-w-[95vw] lt-lg:w-200 lt-md:w-150 mx-auto my-4">
	<SubjectRelations bind:items={subjectRelations} resetKey={subjectRelationsReset} />
	<div class="flex flex-justify-between gap-5">
		<LongpressButton class="w-33 text-lg" onclick={clear}>长按<wbr />再来一张</LongpressButton>
		<Button class="w-20 text-lg" onclick={async () => (showImportDialog = true)}>导入…</Button>
		<TrackListPaste {editor} {currentRelease} />
		<div class="flex-grow-1 h-[1rem] mx-3 p-2"></div>
		<Button
			class="w-31 text-lg"
			onclick={copyPatch}
			onmouseenter={(e: MouseEvent) => {
				hoverCopyPatchBtn = true;
				syncModifiers(e);
			}}
			onmousemove={syncModifiers}
			onmouseleave={() => (hoverCopyPatchBtn = false)}
			title={useAltShiftOnCopy
				? '复制曲目列表（DISC N / 曲目号 / 曲名 / 时长）到剪贴板'
				: useAltOnCopy
					? '复制曲目表（光盘|曲目|原文标题|简体中文标题|时长）到剪贴板'
					: useShiftOnCopy
						? '复制全部 Patch 到剪贴板'
						: '只复制符合条件的 Patch 到剪贴板'}
		>
			{useAltShiftOnCopy
				? '导出曲目列表'
				: useAltOnCopy
					? '复制曲目表'
					: useShiftOnCopy
						? '复制全部 Patch'
						: '复制 Patch'}
		</Button>
		<Cover bind:value={coverState} />
		<Button
			class="{!shouldPackRelaOnly && (shouldPackThenOpen || shouldFastPack) ? '' : 'w-31'} text-lg"
			onclick={pack}
			onmouseenter={(e: MouseEvent) => {
				hoverPackBtn = true;
				syncModifiers(e);
			}}
			onmousemove={syncModifiers}
			onmouseleave={() => (hoverPackBtn = false)}
		>
			{@html shouldPackRelaOnly
				? '仅复制<wbr/>关联'
				: shouldFastPack
					? '极速打包<wbr/>带走'
					: shouldPackThenOpen
						? '打包带走<wbr/>添加新音乐<wbr/>二连击'
						: '打包<wbr/>带走！'}
		</Button>
	</div>
	{#if autoImportStatus.kind !== 'idle'}
		<div
			id="execwb-auto-import-status"
			role={autoImportStatus.kind === 'error' ? 'alert' : 'status'}
			class="mt-2 px-3 py-2 rounded-md text-sm flex flex-wrap items-center gap-3 border-solid border-1 {autoImportStatus.kind === 'error'
				? 'border-[#e2a4a4] bg-[#fff1f1] text-[#8a2d2d]'
				: autoImportStatus.kind === 'success'
					? 'border-[#9ad29a] bg-[#edf9ed] text-[#2d6a2d]'
					: 'border-bgm-grey bg-bgm-beige'}"
		>
			<span class="flex-grow-1">{autoImportStatus.message}</span>
			{#if autoImportStatus.kind === 'loading'}
				<img src="/loading.gif" alt="加载中" class="w-12 opacity-60" />
			{:else}
				{#if autoImportStatus.kind === 'success' && importedSubjectId !== null && sidState.val === importedSubjectId}
					<Button
						class="text-sm shrink-0"
						disabled={autoEditBusy}
						title="先打包到剪贴板，再打开 Bangumi 编辑页"
						onclick={packAndOpenEdit}
					>
						前往条目编辑
					</Button>
				{/if}
				{#if typeof autoSubjectId === 'number'}
				<Button
					class="text-sm shrink-0"
					disabled={autoImporting}
					onclick={async () => {
						await runAutoImport(autoSubjectId, true);
					}}
				>
					{autoImportStatus.kind === 'error' ? '重试' : '重新导入此条目'}
				</Button>
				{/if}
			{/if}
		</div>
	{/if}
	<div class="flex flex-wrap flex-justify-between h-66vh">
		<TrackInfo
			bind:value={trackInfoState.val}
			{onUpdate}
			writeTrackInfoFromRelease={(style: 'parts' | 'tracks') =>
				writeTrackInfo(fromFormalRelease(currentRelease), style)}
			locateCommand={trackLocate}
			class="flex-basis-[38%] flex-grow-4 h-full"
		/>
		<div
			class="flex-basis-[24%] flex-grow-3 h-full min-h-[30.5rem] mt-[0.8rem] flex flex-col flex-justify-between gap-row-xs"
		>
			<Title bind:value={titleState.val} {setState} {editor} class="flex-basis-[1rem]" />
			<InfoBox
				bind:value={infoBoxState.val}
				bind:valueMetaTags={metaTagsState.val}
				{reactiveFields}
				{metaTagsRecentCombosState}
				bind:creditsSyncLocked={infoBoxCreditsLocked.val}
				showCreditsSyncLock={true}
				class="flex-basis-[67%] flex-grow-3"
			/>
			<textarea
				bind:value={descState.val}
				placeholder="简介"
				spellcheck="false"
				class="input-bgm text-sm w-[94%] flex-basis-[18%] flex-grow-2 p-[0.5rem]"
			></textarea>
		</div>
		<Preview
			release={currentRelease}
			{name2staff}
			onTrackClick={onTrackClick}
			class="flex-basis-[28%] flex-grow-4 h-full min-h-[30.5rem] overflow-auto"
		/>
	</div>
	<Settings
		bind:settings={settingsState.val}
		bind:showSettings
		bind:showRelaDB
		{metaTagsRecentCombosState}
		raised={reviewActive}
		onlibrarychange={() => (relationRevision += 1)}
	/>
	<Toast />
	<Scenario
		bind:show={showTour}
		fn={{
			toSettings: () => {
				setTimeout(() => (showSettings = true), 450);
				setTimeout(() => {
					document.getElementById('settings-import-backup')?.scrollIntoView({ behavior: 'smooth' });
				}, 600);
				setTimeout(() => toast('请导入你的配置备份文件'), 1200);
			},
			trySetBGMUID: async (url: string): Promise<string> => {
				const match = url.match(/bgm\.tv\/user\/(.+)/);
				const uid = match ? match[1] : '';
				if (!uid) {
					toast('唔……我看不太明白呢？你的链接大概应该长这样：https://bgm.tv/user/sai', {
						alert: true
					});
					return '';
				}
				settingsState.val = { ...settingsState.val, bgmUID: uid };
				return await getUserNickname(uid);
			},
			startImport: () => {
				Promise.allSettled([
					importPersonCreated(settingsState.val.bgmUID, 10),
					importRelaHistory(settingsState.val.bgmUID, 10)
				]).then(() => {
					toast('导入完成！记得常备份你的关联库哦～');
				});
			},
			exit: () => {
				showTour = false;
			}
		}}
	/>
	<ImportDialog
		bind:show={showImportDialog}
		{editor}
		{dupResolution}
		{removedRela}
		bind:showRelaDB
		libraryVersion={relationRevision}
		bind:reviewing={reviewActive}
		onrelationscommit={commitReviewRelations}
	/>
	<SubmitDialog
		bind:show={showSubmitDialog}
		getSubjectData={marshal}
		getTrackData={() => [
			fromFormalRelease(currentRelease, name2staff),
			currentRelease
				.intoCreatorSummary(name2staff)
				.flatMap(([bid, rt]) => rt.map(([r, pn]) => ({ id: bid, relation: r, eps: pn })))
		]}
		session={session.val}
	/>
	<ConfirmationDialog />
	<Dialog bind:show={overwritePromptShow} transitionType="fade" class="w-[330px]">
		<div class="flex flex-col">
			<h2 class="text-xl font-bold">覆盖当前草稿？</h2>
			<div class="text-sm mb-6">
				当前草稿「{overwritePrompt?.title || '未命名'}」尚未清空。导入条目
				{overwritePrompt?.sid} 会用该条目的数据替换它，旧内容会保存在历史记录中。
			</div>
			<div class="flex justify-end gap-3">
				<Button class="text-lg" onclick={async () => answerOverwrite(false)}>保留草稿</Button>
				<Button
					class="text-lg bg-faint-skyish text-bgm-teal"
					onclick={async () => answerOverwrite(true)}
				>
					覆盖导入
				</Button>
			</div>
		</div>
	</Dialog>
</main>
