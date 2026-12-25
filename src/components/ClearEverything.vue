<script setup lang="ts">
import { Eraser } from '@lucide/vue'
import { useBackup } from '@/composables/useBackup'
import { t } from '@/i18n'

const { clearEverything } = useBackup()
</script>

<template>
  <button type="button" class="button" @click="clearEverything">
    <Eraser aria-hidden="true" />{{ t.clearEverything }}
  </button>
</template>

<style scoped>
.button {
  justify-self: start;
  white-space: normal;
  text-align: start;
}
</style>
