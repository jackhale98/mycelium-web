import { StateEffect } from '@codemirror/state';

/** Redraw decorations (after the live preview setting changes). */
export const redecorate = StateEffect.define<null>();
