"use client";

import { createContext, useContext } from "react";

/**
 * True while the chat is the small floating dock: its composer drops the
 * controls row under the input and puts the send button on the last line below
 * the draft. The large floating dock and the normal center column show the
 * full composer.
 */
export const FloatingSmallChatContext = createContext(false);

export function useFloatingSmallChat(): boolean {
  return useContext(FloatingSmallChatContext);
}
