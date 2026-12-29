// Reloading or closing the page ends the sound at the table (and the players' stream): the browser asks
// first while a session sounds or this page is online. Nothing is lost otherwise, so nothing is asked.

export function askBeforeLeaving(busy: () => boolean) {
  let meant = false;
  window.addEventListener("beforeunload", (e) => {
    if (meant || !busy()) return;
    e.preventDefault();
    e.returnValue = ""; // Safari and older browsers ask only when this is set
  });
  return {
    /** A reload the GM asked for in the app, where the text already said that the sound stops. */
    reload() { meant = true; location.reload(); },
  };
}
