export function mountHomeLight(host: HTMLElement, introStartedAt?: number): {
  play(enabled: boolean): void
  redraw(): void
  finishIntro(): void
  destroy(): void
}
