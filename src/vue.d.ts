import 'vue'

// Attributes that Vue's types don't include yet.
declare module 'vue' {
  interface HTMLAttributes {
    popover?: 'auto' | 'manual' | 'hint' | ''
    /** Suggestions can send what someone types to the maker of the browser. */
    writingsuggestions?: 'true' | 'false'
  }

  interface InputHTMLAttributes {
    webkitdirectory?: boolean
  }
}
