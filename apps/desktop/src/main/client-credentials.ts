import { readFile } from "node:fs/promises";

import { z } from "zod";

import { writeFileAtomic } from "./atomic-file";
import { equalSecrets } from "./secure-equal";
import { createSerialQueue } from "./serial-queue";

const CREDENTIAL_STORAGE_UNAVAILABLE = "系统凭据存储不可用，无法读取配对凭据。";
const CORRUPT_CREDENTIALS = "配对凭据文件已损坏，无法读取。";

const storedClientSchema = z
  .object({
    clientId: z.string().min(1),
    clientName: z.string().min(1),
    token: z.string().min(1),
    pairedAt: z.number().int().nonnegative(),
    lastConnectedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

const storedClientsSchema = z.object({ clients: z.array(storedClientSchema) }).strict();

const storedFileSchema = z
  .object({ version: z.literal(1), ciphertext: z.string().min(1) })
  .strict();

export type PairedClient = z.infer<typeof storedClientSchema>;

type PairedClientSummary = Omit<PairedClient, "token">;

/** Encrypts the credential file; production binds this to Electron safeStorage. */
export type CredentialProtector = {
  isAvailable(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
};

export type ClientCredentialStore = {
  isAvailable(): boolean;
  init(): Promise<void>;
  list(): PairedClientSummary[];
  find(token: string): PairedClient | undefined;
  add(client: PairedClient): Promise<void>;
  update(
    clientId: string,
    changes: { clientName?: string; lastConnectedAt?: number },
  ): Promise<boolean>;
  remove(clientId: string): Promise<boolean>;
  waitForWrites(): Promise<void>;
};

export function createFileClientCredentialStore(
  filePath: string,
  protector: CredentialProtector,
): ClientCredentialStore {
  const serialize = createSerialQueue();
  let clients: PairedClient[] = [];
  let loading: Promise<void> | undefined;

  async function load(): Promise<void> {
    let contents: string;
    try {
      contents = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        clients = [];
        return;
      }
      throw error;
    }

    if (!protector.isAvailable()) {
      throw new Error(CREDENTIAL_STORAGE_UNAVAILABLE);
    }

    let stored: unknown;
    try {
      stored = JSON.parse(contents);
    } catch {
      throw new Error(CORRUPT_CREDENTIALS);
    }
    const file = storedFileSchema.safeParse(stored);
    if (!file.success) {
      throw new Error(CORRUPT_CREDENTIALS);
    }

    let decrypted: unknown;
    try {
      decrypted = JSON.parse(protector.decrypt(Buffer.from(file.data.ciphertext, "base64")));
    } catch {
      throw new Error(CORRUPT_CREDENTIALS);
    }
    const parsed = storedClientsSchema.safeParse(decrypted);
    if (!parsed.success) {
      throw new Error(CORRUPT_CREDENTIALS);
    }
    clients = parsed.data.clients;
  }

  async function startLoading(): Promise<void> {
    try {
      await load();
    } catch (error) {
      loading = undefined;
      throw error;
    }
  }

  function init(): Promise<void> {
    loading ??= startLoading();
    return loading;
  }

  async function persist(next: PairedClient[]): Promise<void> {
    if (!protector.isAvailable()) {
      throw new Error(CREDENTIAL_STORAGE_UNAVAILABLE);
    }
    const ciphertext = protector.encrypt(JSON.stringify({ clients: next })).toString("base64");
    await writeFileAtomic(filePath, JSON.stringify({ version: 1, ciphertext }));
  }

  function change(
    clientId: string,
    update: (client: PairedClient) => PairedClient | undefined,
  ): Promise<boolean> {
    return serialize(async () => {
      await init();
      const index = clients.findIndex((client) => client.clientId === clientId);
      const current = clients[index];
      if (current === undefined) {
        return false;
      }
      const next = [...clients];
      const updated = update(current);
      next.splice(index, 1, ...(updated === undefined ? [] : [updated]));
      await persist(next);
      clients = next;
      return true;
    });
  }

  return {
    isAvailable: () => protector.isAvailable(),
    init,
    list() {
      return clients.map(({ clientId, clientName, pairedAt, lastConnectedAt }) => ({
        clientId,
        clientName,
        pairedAt,
        ...(lastConnectedAt === undefined ? {} : { lastConnectedAt }),
      }));
    },
    find(token) {
      return clients.find((client) => equalSecrets(client.token, token));
    },
    add(client) {
      return serialize(async () => {
        await init();
        const next = [...clients, client];
        await persist(next);
        clients = next;
      });
    },
    update: (clientId, changes) => change(clientId, (client) => ({ ...client, ...changes })),
    remove: (clientId) => change(clientId, () => undefined),
    waitForWrites: () => serialize(async () => {}),
  };
}
