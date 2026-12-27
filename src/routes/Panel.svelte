<script lang="ts">
	import { fly } from 'svelte/transition';

	interface PanelProps {
		buttonId: string;
		shown: boolean;
		children: () => any;
		layerClass?: string;
		side?: 'left' | 'right';
	}
	let {
		buttonId,
		shown = $bindable(),
		children,
		layerClass = 'z-2',
		side = 'right'
	}: PanelProps = $props();
	let node: HTMLElement | undefined = $state();

	function handleClick(event: MouseEvent) {
		// 用派发时的路径快照判断内外：被点的元素可能在这一击里被移除，用 contains 会误判成点击外部
		const path = event.composedPath();
		const target = event.target as HTMLElement;
		if (
			node &&
			!path.includes(node) &&
			!event.defaultPrevented &&
			target.id !== buttonId &&
			!target.className.includes('execwb-prevent-click-outside')
		) {
			shown = false;
		}
	}
</script>

<svelte:document onclick={handleClick} />
<div class="flex items-center justify-center">
	{#if shown}
		<div
			id="menu"
			class="fixed {layerClass} top-0 {side === 'left'
				? 'left-0'
				: 'right-0'} w-100 h-svh bg-bgm-beige border border-gray-200 shadow-xl overflow-y-auto"
			transition:fly={{ x: side === 'left' ? -500 : 500, opacity: 1 }}
			bind:this={node}
		>
			{@render children()}
		</div>
	{/if}
</div>
