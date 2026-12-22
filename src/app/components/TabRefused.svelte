<script lang="ts">
	// In a sheet that couldn't save because another tab edits the vault: the
	// page's own banner about it is behind the sheet.
	import { app } from '../state.svelte';
</script>

{#if app.follower && app.tabRefused}
	<p class="notice warn" role="alert">
		<span
			>Changes can’t be made here while another tab is editing this vault. <button
				type="button"
				class="btn small"
				onclick={() => app.editHere()}>Edit here</button
			></span
		>
	</p>
{/if}
