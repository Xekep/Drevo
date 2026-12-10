import { useLayoutEffect, useRef, type RefObject } from "react";
import { bindDockContentSwipe } from "../components/dock-content-swipe";

export function usePhotoSheetSwipe(
  panel: RefObject<HTMLElement | null>,
  enabled: boolean,
  onDismiss: () => void,
) {
  const dismissFromPhoto = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const sheet = panel.current;
    if (!enabled || !sheet) return;
    let exiting: Animation | undefined;
    function dismiss(dragY = 0) {
      if (exiting || !sheet) return;
      const height = sheet.offsetHeight;
      if (!matchMedia("(max-width: 899px)").matches ||
          matchMedia("(prefers-reduced-motion: reduce)").matches || dragY >= height) {
        onDismiss();
        return;
      }
      // Animating bottom keeps the fixed photo toolbar anchored to the viewport.
      exiting = sheet.animate([{ bottom: `${-dragY}px` }, { bottom: `${-height}px` }],
        { duration: 180, easing: "ease-out", fill: "forwards" });
      exiting.onfinish = onDismiss;
    }
    dismissFromPhoto.current = dismiss;
    const unbind = bindDockContentSwipe(sheet, sheet, true, dismiss, () => {});
    return () => {
      unbind();
      dismissFromPhoto.current = null;
      if (exiting) {
        exiting.onfinish = null;
        exiting.cancel();
      }
    };
  }, [panel, enabled, onDismiss]);
  return () => dismissFromPhoto.current?.();
}
