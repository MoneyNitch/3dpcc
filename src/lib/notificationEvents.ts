export const notificationEvent = "3dpcc:notifications";

export function refreshNotifications() {
  window.dispatchEvent(new Event(notificationEvent));
}
