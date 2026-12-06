<script lang="ts">
  interface DifflabLogoProps {
    class?: string
  }

  let { class: className = 'size-6' }: DifflabLogoProps = $props()
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 24 24"
  fill="none"
  stroke="var(--primary-foreground)"
  stroke-width="1.5"
  stroke-linecap="round"
  stroke-linejoin="round"
  class="{className} shrink-0"
  aria-hidden="true"
>
  <rect
    x="2.75"
    y="2.75"
    width="18.5"
    height="18.5"
    rx="3.25"
    transform="rotate(45 12 12)"
    fill="var(--primary)"
    stroke="none"
  />
  <line x1="7.4" y1="9.25" x2="10.2" y2="9.25" />
  <line x1="12.6" y1="9.25" x2="13.7" y2="9.25" />
  <line x1="16.1" y1="9.25" x2="18.8" y2="9.25" />
  <path d="M7.5 15.5c2.2 0 3.9-1.5 3.9-5.05" />
  <path d="M14.9 10.45v3.4a1.65 1.65 0 0 0 1.65 1.65h.35" />
  <circle cx="6.2" cy="9.25" r="1.15" fill="var(--primary)" />
  <circle cx="6.2" cy="15.5" r="1.15" fill="var(--primary)" />
  <circle cx="11.4" cy="9.25" r="1.15" fill="var(--primary)" />
  <circle cx="14.9" cy="9.25" r="1.15" fill="var(--primary)" />
  <circle cx="18.1" cy="15.5" r="1.15" fill="var(--primary)" />
</svg>
