import "server-only";

import postgres from "postgres";
import type { ConnectionOptions as TlsOptions } from "node:tls";
import { getApplicationEnvironment, type ApplicationEnvironment } from "@/lib/env";

type DatabaseClient = ReturnType<typeof postgres>;
type DatabaseGlobal = typeof globalThis & {
  mavenRoastersDatabasePromise?: Promise<DatabaseClient>;
};

const globalForDatabase = globalThis as DatabaseGlobal;

/** Build explicit Node TLS options; URI sslmode is validated then handled here. */
export function createVerifiedTlsOptions(
  environment: ApplicationEnvironment,
): TlsOptions {
  return {
    ca: environment.certificatePem,
    rejectUnauthorized: true,
    servername: environment.databaseHost,
    minVersion: "TLSv1.2",
  };
}

function createClient(environment: ApplicationEnvironment): DatabaseClient {
  const connectionUri = new URL(environment.databaseUrl);
  // We validated sslmode=verify-full and any URI CA path matches the configured
  // certificate; use the explicit TLS object so URI options cannot replace it.
  connectionUri.searchParams.delete("sslmode");
  connectionUri.searchParams.delete("sslrootcert");

  return postgres(connectionUri.toString(), {
    ssl: createVerifiedTlsOptions(environment),
    max: 3,
    idle_timeout: 20,
    connect_timeout: 15,
    max_lifetime: 60 * 30,
    prepare: false,
    onnotice: false,
    debug: false,
    connection: {
      application_name: "maven-roasters-analytics-web",
    },
    types: {
      bigint: postgres.BigInt,
      numeric: { from: [1700], parse: (value: string) => value },
      date: { from: [1082], parse: (value: string) => value },
      time: { from: [1083], parse: (value: string) => value },
      timestamp: { from: [1114, 1184], parse: (value: string) => value },
    },
  });
}

/** Reuse one lazy pool across requests and development hot reload. */
export function getDatabase(): Promise<DatabaseClient> {
  if (!globalForDatabase.mavenRoastersDatabasePromise) {
    globalForDatabase.mavenRoastersDatabasePromise = getApplicationEnvironment()
      .then(createClient)
      .catch((error: unknown) => {
        delete globalForDatabase.mavenRoastersDatabasePromise;
        throw error;
      });
  }

  return globalForDatabase.mavenRoastersDatabasePromise;
}

/** Close the shared pool for standalone validators and test processes. */
export async function closeDatabase(): Promise<void> {
  const clientPromise = globalForDatabase.mavenRoastersDatabasePromise;
  if (!clientPromise) return;

  try {
    const client = await clientPromise;
    await client.end({ timeout: 5 });
  } finally {
    delete globalForDatabase.mavenRoastersDatabasePromise;
  }
}

/** Convert values to JSON without losing PostgreSQL integer/decimal precision. */
export function serializeDatabaseValue(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeDatabaseValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        serializeDatabaseValue(item),
      ]),
    );
  }
  // NUMERIC results remain decimal strings; dates and times use ISO-like text.
  return value;
}
