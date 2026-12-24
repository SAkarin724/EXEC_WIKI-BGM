<script lang="ts">
	import type { RawRelease } from './lang-rkgk.ts';
	import RkgkEditor from './RkgkEditor.svelte';

	interface TrackInfoProps {
		value: string;
		onUpdate: (disc: RawRelease) => void;
		writeTrackInfoFromRelease: (style: 'tracks' | 'parts') => string;
		locateCommand?: { line: number; seq: number } | null;
		class?: string;
	}
	let {
		value = $bindable(),
		onUpdate,
		writeTrackInfoFromRelease,
		locateCommand,
		class: class_ = '',
		...rest
	}: TrackInfoProps = $props();
</script>

<div {...rest} class="{class_} max-w-130">
	<RkgkEditor
		class="h-full min-h-[30.5rem] max-w-130 pr-3 py-3 text-sm"
		styles={{
			'&': { height: '30.5rem', border: '1px solid lightgray', borderRadius: '0.25rem' }
		}}
		{onUpdate}
		{writeTrackInfoFromRelease}
		{locateCommand}
		bind:value
	/>
</div>