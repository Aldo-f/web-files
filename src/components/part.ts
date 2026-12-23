import { type Component, defineAsyncComponent } from 'vue'
import MissingPart from './MissingPart.vue'

/** A part of the site that loads when it is first used. */
export const part = <T extends Component>(loader: () => Promise<{ default: T }>) =>
  defineAsyncComponent<T>({ loader, errorComponent: MissingPart })
