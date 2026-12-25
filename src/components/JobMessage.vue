<script setup lang="ts">
import { computed } from 'vue'
import FileName from '@/components/FileName'
import type { useFiles } from '@/composables/useFiles'
import { t } from '@/i18n'
import { progressText, timeLeft } from '@/lib/progressText'

const props = defineProps<{ job: NonNullable<ReturnType<typeof useFiles>['job']['value']> }>()

const progress = computed(() => props.job.progress)
</script>

<template>
  <div>
    <div class="job">
      <strong>{{ job.label }}</strong>
      <!-- Without a value it only shows that something happens. -->
      <progress :aria-label="job.label" :value="progress.part ?? undefined" />
      <p class="progress"><FileName :name="progress.name" /></p>
      <p v-if="progressText(progress)" class="amount">{{ progressText(progress) }}</p>
      <p v-if="progress.left !== null">{{ timeLeft(progress.left) }}</p>
      <p v-if="job.onDisk">{{ t.keepConnected }}</p>
    </div>
    <button type="button" class="button" @click="job.cancel">{{ t.stop }}</button>
  </div>
</template>

<style scoped>
.job {
  flex: 1;
  min-width: 0;
  padding-block: 0.375rem;
}

progress {
  display: block;
  width: 100%;
  height: 4px;
  margin-block: 0.375rem;
  overflow: hidden;
  border: 0;
  border-radius: 2px;
  appearance: none;
  background: var(--line);
}

progress::-webkit-progress-bar {
  background: var(--line);
}

progress::-webkit-progress-value {
  background: var(--accent);
}

progress::-moz-progress-bar {
  background: var(--accent);
}

/* Moves on the element itself, because browsers don't agree on the parts inside. */
progress:indeterminate {
  background: linear-gradient(90deg, transparent, var(--accent), transparent) 0 0 / 40% 100% no-repeat var(--line);
  animation: busy 1.5s linear infinite;
}

progress:indeterminate::-webkit-progress-bar {
  background: none;
}

progress:indeterminate::-moz-progress-bar {
  background: none;
}

@keyframes busy {
  from {
    background-position-x: -70%;
  }

  to {
    background-position-x: 170%;
  }
}

@media (prefers-reduced-motion: reduce) {
  progress:indeterminate {
    background: repeating-linear-gradient(90deg, var(--accent) 0 0.5rem, var(--line) 0.5rem 1rem);
    animation: none;
  }
}

.progress {
  overflow: hidden;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.amount {
  font-variant-numeric: tabular-nums;
}
</style>
