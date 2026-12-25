<script setup lang="ts">
import { ArrowLeft, Save } from '@lucide/vue'
import { onMounted, ref, useTemplateRef } from 'vue'
import { t } from '@/i18n'
import { giveFocus } from '@/lib/focus'
import type { Placed } from '@/lib/pdf'
import type { PdfPages } from '@/lib/pdfPages'
import type { NumberedPage, PictureType } from '@/lib/pdfPictures'
import PdfPage from './PdfPage.vue'

const DRAW_WIDTH = 1000

defineProps<{ pages: PdfPages; choices: NumberedPage[]; stamps: Placed[]; saving: boolean }>()
const emit = defineEmits<{ save: [type: PictureType, dotsPerInch: number]; back: [] }>()

const title = useTemplateRef('title')
const type = ref<PictureType>('image/jpeg')
const dotsPerInch = ref(150)

onMounted(() => giveFocus(() => title.value))
</script>

<template>
  <div class="pictures">
    <h3 ref="title" tabindex="-1">{{ t.savePictures }}</h3>
    <p>{{ t.savePicturesHelp(choices.length) }}</p>
    <form @submit.prevent="emit('save', type, dotsPerInch)">
      <label>
        {{ t.pictureType }}
        <select v-model="type" class="field">
          <option value="image/jpeg">{{ t.pictureJpg }}</option>
          <option value="image/png">{{ t.picturePng }}</option>
        </select>
      </label>
      <label>
        {{ t.pictureQuality }}
        <select v-model="dotsPerInch" class="field">
          <option :value="150">{{ t.pictureScreen }}</option>
          <option :value="300">{{ t.picturePrint }}</option>
        </select>
      </label>
      <button class="button primary" :disabled="saving"><Save aria-hidden="true" />{{ t.save }}</button>
      <button type="button" class="button" @click="emit('back')"><ArrowLeft aria-hidden="true" />{{ t.backToPages }}</button>
    </form>
    <PdfPage
      v-for="{ index, turn, number } in choices"
      :key="index"
      :pages="pages"
      :index="index"
      :turn="turn"
      :width="DRAW_WIDTH"
      :stamps="stamps.filter(({ page }) => page === index)"
      :label="t.page(number)"
      large
    />
  </div>
</template>

<style scoped>
.pictures {
  display: grid;
  align-content: start;
  gap: 0.75rem;
  padding: 0 1rem 1rem;
}

h3 {
  margin: 0;
}

form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem;
}

label {
  flex: 1 1 10rem;
}
</style>
