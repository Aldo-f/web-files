<script setup lang="ts">
import { FileUp, FolderInput, FolderPlus, HardDrive, Files, X } from '@lucide/vue'
import { useFiles } from '@/composables/useFiles'
import FilePicker from './FilePicker.vue'

const { locations, current, supportsDisk, goTo, addDiskFolder, removeLocation, openUploads, openFolderCopy } =
  useFiles()

async function add() {
  const location = await addDiskFolder()
  if (location) await goTo(location)
}
</script>

<template>
  <aside>
    <h1><img src="/favicon.svg" alt="" width="24" height="24" />Web Files</h1>

    <nav v-if="locations.length" aria-label="Locations">
      <ul>
        <li v-for="location in locations" :key="location.id" :class="{ current: location === current }">
          <button
            type="button"
            class="location"
            :aria-current="location === current ? 'page' : undefined"
            @click="goTo(location)"
          >
            <component :is="location.onDisk ? HardDrive : Files" aria-hidden="true" />
            <span>
              {{ location.name }}
              <small>{{ location.onDisk ? 'On this PC' : 'Working copy' }}</small>
            </span>
          </button>
          <button
            type="button"
            class="icon-button"
            :aria-label="`Remove ${location.name} from this list`"
            :title="location.onDisk ? 'Remove from list (keeps the files)' : 'Close working copy'"
            @click="removeLocation(location)"
          >
            <X aria-hidden="true" />
          </button>
        </li>
      </ul>
    </nav>

    <div class="add">
      <FilePicker @pick="openUploads"><FileUp aria-hidden="true" />Open files</FilePicker>
      <FilePicker folder @pick="openFolderCopy">
        <FolderInput aria-hidden="true" />Check Downloads
      </FilePicker>
      <button v-if="supportsDisk" type="button" class="button" @click="add">
        <FolderPlus aria-hidden="true" />Add folder
      </button>
    </div>

    <p class="privacy">Your files stay on this PC. Nothing is sent to a server.</p>
  </aside>
</template>

<style scoped>
aside {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-height: 0;
  padding: 1rem 0.75rem;
  border-inline-end: 1px solid var(--line);
  background: var(--panel);
  overflow: auto;
}

h1 {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding-inline: 0.25rem;
}

li {
  display: flex;
  align-items: center;
  border-radius: var(--radius);
}

li:hover {
  background: var(--hover);
}

li.current {
  background: var(--selected);
}

.location {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  padding: 0.375rem 0.5rem;
  border: 0;
  border-radius: var(--radius);
  background: none;
  text-align: start;
}

.location svg {
  flex: none;
  width: 1.125rem;
  color: var(--accent);
}

.location span {
  min-width: 0;
  overflow-wrap: anywhere;
}

small {
  display: block;
  font-size: 0.8125rem;
  color: var(--muted);
}

.add {
  display: grid;
  gap: 0.5rem;
}

.add :deep(.button) {
  justify-content: flex-start;
}

.privacy {
  margin-top: auto;
  padding-inline: 0.25rem;
  font-size: 0.8125rem;
  color: var(--muted);
}

@media (max-width: 48rem) {
  aside {
    border-inline-end: 0;
    border-block-end: 1px solid var(--line);
  }

  .add {
    display: flex;
    flex-wrap: wrap;
  }
}
</style>
