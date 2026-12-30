import { bindingLabel, DEFAULT_BINDINGS, isReserved, KEY_ACTIONS, LEFT_HANDED, rebind, type Bindings, type KeyAction } from '../input/keymap'
import { t as tr } from '../i18n/i18n'

/**
 * The key settings, a panel over the menu: each action with its keys. Click an action and press the
 * new key (Esc cancels). Two ready-made sets: the usual one and left-handed.
 */
export class KeysView {
  private waiting: KeyAction | null = null
  private bindings: Bindings = DEFAULT_BINDINGS

  constructor(
    private readonly el: HTMLElement,
    private readonly card: HTMLElement,
    private readonly letter: (code: string) => string | undefined,
    private readonly onChange: (b: Bindings) => void,
  ) {
    el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement
      const bind = t.closest('[data-bind]') as HTMLElement | null
      if (bind) {
        this.waiting = bind.dataset.bind as KeyAction
        this.render()
        return
      }
      const preset = t.closest('[data-preset]') as HTMLElement | null
      if (preset) this.set(preset.dataset.preset === 'left' ? LEFT_HANDED : DEFAULT_BINDINGS)
      if (t.closest('[data-keysclose]')) this.close()
    })
    // While waiting for a key, that key is taken here and goes nowhere else.
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.open) return
        e.stopPropagation()
        e.preventDefault()
        if (!this.waiting) {
          if (e.code === 'Escape') this.close()
          return
        }
        const action = this.waiting
        this.waiting = null
        if (e.code === 'Escape') {
          this.render()
          return
        }
        if (isReserved(e.code)) {
          this.render(tr('{key} is al in gebruik door het spel (menu, chat, geluid, zoom).', { key: bindingLabel(e.code, this.letter) }))
          return
        }
        this.set(rebind(this.bindings, action, e.code))
      },
      true,
    )
  }

  get open(): boolean {
    return this.card.classList.contains('keys')
  }

  show(b: Bindings): void {
    this.bindings = b
    this.waiting = null
    this.card.classList.remove('help')
    this.card.classList.add('keys')
    this.render()
  }

  close(): void {
    this.waiting = null
    this.card.classList.remove('keys')
  }

  private set(b: Bindings): void {
    this.bindings = b
    this.onChange(b)
    this.render()
  }

  private render(note = ''): void {
    const label = (codes: string[]) => codes.map((c) => bindingLabel(c, this.letter)).join(' / ')
    this.el.innerHTML = `
      <h2>${tr('Toetsen')} <button class="secondary" data-keysclose>${tr('Klaar##close')}</button></h2>
      <div class="kpresets"><button class="secondary" data-preset="default">${tr('Standaard')}</button><button class="secondary" data-preset="left">${tr('Linkshandig')}</button></div>
      ${KEY_ACTIONS.map(
        (a) =>
          `<div class="krow"><span>${a.label}</span><button data-bind="${a.id}" class="${this.waiting === a.id ? 'wait' : ''}">${this.waiting === a.id ? tr('Druk op een toets…') : label(this.bindings[a.id])}</button></div>`,
      ).join('')}
      <p class="help">${note || tr('Klik op een actie en druk op de nieuwe toets (Esc = annuleren). Een toets kan maar één ding doen. Linkshandig: lopen met de pijltjes, de bal spelen met S, D en A (op AZERTY: S, D en Q).')}</p>
      <p class="help">${tr('Vast: Esc menu · Enter chatten · M geluid · F prestaties · + / − zoomen. De muis blijft richten (linkermuisknop = grond, rechts = lucht).')}</p>`
  }
}
