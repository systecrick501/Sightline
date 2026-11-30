import { AvananClient } from "./avanan.js";
import { CREDENTIAL_FIELDS } from "./fields.js";
import { HuntressClient } from "./huntress.js";
import { Microsoft365Client } from "./microsoft365.js";
import { NinjaOneClient } from "./ninjaone.js";
import { SonicWallClient } from "./sonicwall.js";

export { CREDENTIAL_FIELDS };

export const SOURCE_CLIENTS = {
  microsoft365: Microsoft365Client,
  ninjaone: NinjaOneClient,
  huntress: HuntressClient,
  avanan: AvananClient,
  sonicwall: SonicWallClient,
};

export function publicMethods(clientClass) {
  const names = [];
  let proto = clientClass.prototype;
  while (proto && proto !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (typeof descriptor?.value === "function") names.push(name);
    }
    proto = Object.getPrototypeOf(proto);
  }
  return names.sort();
}
