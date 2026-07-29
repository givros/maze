export type UIActions = {
  onStart: () => void;
  onResume: () => void;
  onRestart: () => void;
  onMenu: () => void;
  onMute: (muted: boolean) => void;
};

export class UIManager {
  private readonly hud = this.getElement('#hud');
  private readonly flagValue = this.getElement('#flag-value');
  private readonly reticle = this.getElement('#reticle');
  private readonly prompt = this.getElement('#interaction-prompt');
  private readonly holdFill = this.getElement('#hold-fill');
  private readonly startPanel = this.getElement('#start-screen');
  private readonly pausePanel = this.getElement('#pause-screen');
  private readonly victoryPanel = this.getElement('#victory-screen');
  private readonly victoryTime = this.getElement('#victory-time');
  private readonly victoryFlags = this.getElement('#victory-flags');
  private readonly vignette = this.getElement('#vignette');
  private readonly mapHint = this.getElement('#map-state-hint');
  private readonly buttons: HTMLButtonElement[];
  private muted = false;

  constructor(private readonly actions: UIActions) {
    this.buttons = [...document.querySelectorAll<HTMLButtonElement>('button[data-action]')];
    for (const button of this.buttons) {
      button.addEventListener('click', this.onButtonClick);
      button.addEventListener('pointerenter', this.onButtonHover);
    }
    this.showStart();
  }

  showStart(): void {
    this.startPanel.classList.add('is-visible');
    this.pausePanel.classList.remove('is-visible');
    this.victoryPanel.classList.remove('is-visible');
    this.hud.classList.remove('is-visible');
    this.reticle.classList.remove('is-visible');
    this.clearPrompt();
  }

  beginPlaying(): void {
    this.startPanel.classList.remove('is-visible');
    this.pausePanel.classList.remove('is-visible');
    this.victoryPanel.classList.remove('is-visible');
    this.hud.classList.add('is-visible');
    this.reticle.classList.add('is-visible');
  }

  showPause(): void {
    this.pausePanel.classList.add('is-visible');
    this.reticle.classList.remove('is-visible');
    this.clearPrompt();
  }

  hidePause(): void {
    this.pausePanel.classList.remove('is-visible');
    this.reticle.classList.add('is-visible');
  }

  showVictory(elapsed: number, flagsPlaced: number): void {
    this.victoryTime.textContent = this.formatTime(elapsed);
    this.victoryFlags.textContent = `${flagsPlaced} / 10`;
    this.victoryPanel.classList.add('is-visible');
    this.hud.classList.remove('is-visible');
    this.reticle.classList.remove('is-visible');
    this.clearPrompt();
  }

  updateFlagCount(remaining: number): void {
    this.flagValue.textContent = `${remaining}/10`;
  }

  setPrompt(text: string, holdProgress = 0): void {
    this.prompt.textContent = text;
    this.prompt.classList.toggle('is-visible', text.length > 0);
    this.holdFill.style.setProperty('--hold-progress', String(Math.max(0, Math.min(1, holdProgress))));
    this.holdFill.classList.toggle('is-visible', holdProgress > 0);
  }

  clearPrompt(): void {
    this.setPrompt('');
  }

  setMapOpen(open: boolean): void {
    this.hud.classList.toggle('map-open', open);
    this.reticle.classList.toggle('is-visible', !open);
    this.mapHint.classList.toggle('is-visible', open);
  }

  setSprinting(sprinting: boolean): void {
    this.vignette.classList.toggle('is-sprinting', sprinting);
  }

  setEscaping(escaping: boolean): void {
    document.body.classList.toggle('is-escaping', escaping);
  }

  dispose(): void {
    for (const button of this.buttons) {
      button.removeEventListener('click', this.onButtonClick);
      button.removeEventListener('pointerenter', this.onButtonHover);
    }
  }

  private readonly onButtonClick = (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const action = button.dataset.action;
    if (action === 'start') this.actions.onStart();
    else if (action === 'resume') this.actions.onResume();
    else if (action === 'restart') this.actions.onRestart();
    else if (action === 'menu') this.actions.onMenu();
    else if (action === 'mute') {
      this.muted = !this.muted;
      button.textContent = this.muted ? 'SOUND OFF' : 'SOUND ON';
      button.setAttribute('aria-pressed', String(this.muted));
      this.actions.onMute(this.muted);
    }
  };

  private readonly onButtonHover = () => {
    // A custom event keeps UI presentation decoupled from the Web Audio owner.
    window.dispatchEvent(new CustomEvent('maze-ui-hover'));
  };

  private formatTime(elapsed: number): string {
    const minutes = Math.floor(elapsed / 60).toString().padStart(2, '0');
    const seconds = Math.floor(elapsed % 60).toString().padStart(2, '0');
    return `${minutes}:${seconds}`;
  }

  private getElement(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing UI element: ${selector}`);
    return element;
  }
}
