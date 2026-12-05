import "server-only";

import { access, readFile, stat } from "node:fs/promises";
import { X509Certificate } from "node:crypto";
import path from "node:path";
import { z } from "zod";

const environmentSchema = z.object({
  DATABASE_READONLY_URL: z.string().trim().min(1),
  DATABASE_SSLROOTCERT: z.string().trim().min(1),
});

export const EXPECTED_POOLER_HOST =
  "aws-0-ap-southeast-1.pooler.supabase.com";
const FORBIDDEN_URL_TLS_OPTIONS = [
  "sslcert",
  "sslkey",
  "sslpassword",
  "ssl",
  "sslnegotiation",
];

export class ApplicationEnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApplicationEnvironmentError";
  }
}

export type ApplicationEnvironment = {
  databaseUrl: string;
  databaseHost: string;
  databaseName: string;
  databasePort: number;
  databaseUser: string;
  certificatePath: string;
  certificatePem: string;
};

/** Validate the app's read-only PostgreSQL settings without exposing values. */
export async function validateApplicationEnvironment(
  source: Record<string, string | undefined>,
  applicationRoot = process.cwd(),
): Promise<ApplicationEnvironment> {
  const parsed = environmentSchema.safeParse(source);
  if (!parsed.success) {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL and DATABASE_SSLROOTCERT must be configured.",
    );
  }

  let databaseUrl: URL;
  try {
    databaseUrl = new URL(parsed.data.DATABASE_READONLY_URL);
  } catch {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL must be a valid PostgreSQL URI.",
    );
  }

  if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL must use PostgreSQL.",
    );
  }

  let databaseUser: string;
  try {
    databaseUser = decodeURIComponent(databaseUrl.username);
  } catch {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL contains an invalid username encoding.",
    );
  }

  if (!/^maven_dashboard_login\.[A-Za-z0-9_-]+$/.test(databaseUser)) {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL must authenticate as the approved dashboard login.",
    );
  }

  if (
    databaseUrl.hostname.toLowerCase() !== EXPECTED_POOLER_HOST ||
    databaseUrl.port !== "5432" ||
    databaseUrl.pathname !== "/postgres"
  ) {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL does not match the approved Session Pooler endpoint.",
    );
  }

  const sslModes = databaseUrl.searchParams.getAll("sslmode");
  if (sslModes.length !== 1 || sslModes[0] !== "verify-full") {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL must explicitly require sslmode=verify-full.",
    );
  }

  if (
    FORBIDDEN_URL_TLS_OPTIONS.some((option) =>
      databaseUrl.searchParams.has(option),
    ) || databaseUrl.searchParams.getAll("sslrootcert").length > 1
  ) {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL contains a conflicting TLS option.",
    );
  }

  if (!databaseUrl.password) {
    throw new ApplicationEnvironmentError(
      "DATABASE_READONLY_URL must include the configured read-only credential.",
    );
  }

  if (path.isAbsolute(parsed.data.DATABASE_SSLROOTCERT)) {
    throw new ApplicationEnvironmentError(
      "DATABASE_SSLROOTCERT must be relative to the web application directory.",
    );
  }

  const certificatePath = path.resolve(
    applicationRoot,
    parsed.data.DATABASE_SSLROOTCERT,
  );
  const uriCertificatePath = databaseUrl.searchParams.get("sslrootcert");
  if (uriCertificatePath) {
    const projectRoot = path.resolve(applicationRoot, "..");
    const matchesConfiguredCertificate = [
      path.resolve(applicationRoot, uriCertificatePath),
      path.resolve(projectRoot, uriCertificatePath),
    ].some(
      (candidate) =>
        path.normalize(candidate).toLowerCase() ===
        path.normalize(certificatePath).toLowerCase(),
    );
    if (!matchesConfiguredCertificate) {
      throw new ApplicationEnvironmentError(
        "DATABASE_READONLY_URL specifies a different CA certificate path.",
      );
    }
  }

  let certificatePem: string;
  try {
    await access(/* turbopackIgnore: true */ certificatePath);
    if (!(await stat(/* turbopackIgnore: true */ certificatePath)).isFile()) {
      throw new Error("not a file");
    }
    certificatePem = await readFile(
      /* turbopackIgnore: true */ certificatePath,
      "utf8",
    );
  } catch {
    throw new ApplicationEnvironmentError(
      "The configured PostgreSQL CA certificate is unavailable or unreadable.",
    );
  }

  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(certificatePem);
  } catch {
    throw new ApplicationEnvironmentError(
      "The configured PostgreSQL CA certificate is not a valid PEM certificate.",
    );
  }

  const now = Date.now();
  if (
    Date.parse(certificate.validFrom) > now ||
    Date.parse(certificate.validTo) <= now
  ) {
    throw new ApplicationEnvironmentError(
      "The configured PostgreSQL CA certificate is outside its validity period.",
    );
  }

  return {
    databaseUrl: databaseUrl.toString(),
    databaseHost: databaseUrl.hostname,
    databaseName: databaseUrl.pathname.slice(1),
    databasePort: Number(databaseUrl.port),
    databaseUser,
    certificatePath,
    certificatePem,
  };
}

export function getApplicationEnvironment(): Promise<ApplicationEnvironment> {
  return validateApplicationEnvironment(process.env);
}
