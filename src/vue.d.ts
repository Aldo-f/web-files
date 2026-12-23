import 'vue'

// Attributes that Vue's types don't include yet.
declare module 'vue' {
  interface HTMLAttributes {
    popover?: 'auto' | 'manual' | 'hint' | ''
  }

  interface InputHTMLAttributes {
    webkitdirectory?: boolean
  }
}
