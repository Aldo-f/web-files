<script setup lang="ts">
import { computed } from 'vue'
import { locale, t } from '@/i18n'
import { canBecomeUtf8, CHARACTER_SETS, type TextContent } from '@/lib/preview'

defineProps<{ content: TextContent }>()
const emit = defineEmits<{ choose: [encoding: string]; convert: [] }>()

const options = computed(() => {
  const names = new Intl.DisplayNames(locale.value, { type: 'language' })
  return CHARACTER_SETS.map(([encoding, languages]) => {
    const used = languages.map((language) => names.of(language)).join(', ')
    return { encoding, label: used ? `${used} (${encoding})` : encoding }
  })
})
</script>

<template>
  <div class="character-set">
    <label>
      {{ t.characterSet }}
      <select class="field" :value="content.encoding" @change="emit('choose', ($event.target as HTMLSelectElement).value)">
        <option v-for="{ encoding, label } in options" :key="encoding" :value="encoding">{{ label }}</option>
      </select>
    </label>
    <button v-if="canBecomeUtf8(content)" type="button" class="button" @click="emit('convert')">{{ t.editAsUtf8 }}</button>
  </div>
</template>

<style scoped>
.character-set {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 0.5rem;
  padding: 0 1rem 0.75rem;
}

label {
  flex: 1 1 12rem;
  min-width: 0;
}
</style>
