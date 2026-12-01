export function stubDialog(): () => void {
  const prototype = HTMLDialogElement.prototype;
  if (typeof prototype.showModal === "function" && typeof prototype.close === "function") {
    return () => undefined;
  }
  const showModal = Object.getOwnPropertyDescriptor(prototype, "showModal");
  const close = Object.getOwnPropertyDescriptor(prototype, "close");
  Object.defineProperties(prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  return () => {
    if (showModal === undefined) {
      Reflect.deleteProperty(prototype, "showModal");
    } else {
      Object.defineProperty(prototype, "showModal", showModal);
    }
    if (close === undefined) {
      Reflect.deleteProperty(prototype, "close");
    } else {
      Object.defineProperty(prototype, "close", close);
    }
  };
}
