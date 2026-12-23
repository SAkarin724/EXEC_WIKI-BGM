<script lang="ts">
	import { page } from '$app/state';
	import Editor from '../../Editor.svelte';

	let rawSid = $derived(page.params.sid ?? '');
	let autoSubjectId = $derived.by(() => {
		if (!/^[1-9]\d*$/.test(rawSid)) return null;
		const sid = Number(rawSid);
		return Number.isSafeInteger(sid) ? sid : null;
	});
</script>

<svelte:head>
	<title>{autoSubjectId ? `${autoSubjectId} · ` : ''}EXEC_WIKI=BGM/.</title>
</svelte:head>

<Editor {autoSubjectId} />