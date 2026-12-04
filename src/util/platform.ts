import {useEffect, useState} from "react";

// Mobile Chromium browsers that run extensions (Kiwi, Lemur, Edge for
// Android) show the popup as a full page already, so opening another tab
// only stacks tabs.
export function isMobileBrowser(): boolean {
  const uaData = (navigator as any).userAgentData;
  if (uaData && typeof uaData.mobile === "boolean") return uaData.mobile;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

// True when this page is the toolbar popup. chrome.tabs.getCurrent has no tab
// to return there; in a browser tab or the confirmation window it does.
export function useIsToolbarPopup(): boolean {
  const [isPopup, setIsPopup] = useState(false);

  useEffect(() => {
    let cancelled = false;
    try {
      chrome.tabs.getCurrent((tab) => {
        if (!cancelled) setIsPopup(!tab);
      });
    } catch (e) {
      setIsPopup(false);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  return isPopup;
}

export function openInTab(hash = ""): void {
  chrome.tabs.create({url: chrome.runtime.getURL("popup.html") + hash});
}
