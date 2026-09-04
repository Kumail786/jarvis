import { userInfo } from "node:os";
import { runPowerShell, runPowerShellWithInput, runPowerShellWithInputSync } from "./powershell.js";

/**
 * Windows Credential Manager — the platform's own credential vault, and the honest
 * counterpart to the macOS Keychain the darwin backend uses.
 *
 * Reached by P/Invoking `advapi32`'s Cred* API from a compiled-on-demand C# shim, because
 * Windows PowerShell has no built-in cmdlet that can read a secret *back* out
 * (`cmdkey` writes and lists, but will never return a stored password). The alternative —
 * a DPAPI-encrypted file Jarvis manages itself — would work, but it puts Jarvis in charge
 * of a secret store the user cannot see, rotate, or revoke. Credentials written here show
 * up in Control Panel → Credential Manager → Windows Credentials, which is where someone
 * would look for them, and where they can delete them without Jarvis's help.
 */
const CRED_SHIM = `
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class JarvisCred {
  private const uint GENERIC = 1;
  private const uint PERSIST_LOCAL_MACHINE = 2;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWriteW(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDeleteW(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);

  public static string Read(string target) {
    IntPtr handle;
    if (!CredReadW(target, GENERIC, 0, out handle)) { return null; }
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(handle, typeof(CREDENTIAL));
      if (cred.CredentialBlobSize == 0) { return ""; }
      byte[] blob = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);
      return Encoding.Unicode.GetString(blob);
    } finally {
      CredFree(handle);
    }
  }

  public static void Write(string target, string userName, string secret) {
    byte[] blob = Encoding.Unicode.GetBytes(secret);
    // CRED_MAX_CREDENTIAL_BLOB_SIZE. An API key is nowhere near this, but a caller
    // passing a whole file would otherwise fail inside the API with a bare error code.
    if (blob.Length > 2560) { throw new Exception("Secret is too large for Credential Manager (2560 byte limit)."); }
    CREDENTIAL cred = new CREDENTIAL();
    cred.Type = GENERIC;
    cred.TargetName = target;
    cred.Persist = PERSIST_LOCAL_MACHINE;
    cred.UserName = userName;
    cred.CredentialBlobSize = (uint)blob.Length;
    cred.CredentialBlob = Marshal.AllocCoTaskMem(blob.Length);
    try {
      Marshal.Copy(blob, 0, cred.CredentialBlob, blob.Length);
      if (!CredWriteW(ref cred, 0)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      }
    } finally {
      Marshal.FreeCoTaskMem(cred.CredentialBlob);
    }
  }

  public static bool Delete(string target) {
    return CredDeleteW(target, GENERIC, 0);
  }
}
'@
`;

/**
 * Sentinels rather than an empty stdout, so "no such credential" is distinguishable from
 * "PowerShell failed before it got that far" — the two need different handling and an
 * empty string cannot tell them apart.
 */
const ABSENT = "__JARVIS_SECRET_ABSENT__";

function readScript(service: string): string {
  return `${CRED_SHIM}
$value = [JarvisCred]::Read(${psLiteral(service)})
if ($null -eq $value) { [Console]::Out.Write('${ABSENT}') } else { [Console]::Out.Write($value) }`;
}

/**
 * A PowerShell single-quoted literal. Only `'` is special inside one (doubled to escape),
 * so nothing else needs handling — and a service name can then never be read as code.
 */
export function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function interpret(stdout: string, exitCode: number, stderr: string, service: string): string | undefined {
  if (exitCode !== 0) {
    throw new Error(`Could not read the credential for "${service}" from Credential Manager: ${stderr.trim()}`);
  }
  const value = stdout.trim();
  if (value === ABSENT || value.length === 0) return undefined;
  return value;
}

export function readSecretSync(service: string): string | undefined {
  try {
    const result = runPowerShellWithInputSync(readScript(service), "");
    return interpret(result.stdout, result.exitCode, result.stderr, service);
  } catch {
    return undefined;
  }
}

export async function readSecret(service: string): Promise<string> {
  const result = await runPowerShellWithInput(readScript(service), "");
  const value = interpret(result.stdout, result.exitCode, result.stderr, service);
  if (value === undefined) {
    throw new Error(`No Credential Manager entry found for "${service}"`);
  }
  return value;
}

/**
 * The secret arrives on stdin, never in argv: `Get-CimInstance Win32_Process` exposes
 * every process's command line to any local user, so a key passed as an argument is a key
 * published to the machine.
 */
export async function writeSecret(service: string, value: string): Promise<void> {
  const script = `${CRED_SHIM}
$secret = [Console]::In.ReadToEnd()
[JarvisCred]::Write(${psLiteral(service)}, ${psLiteral(userInfo().username)}, $secret)`;
  const result = await runPowerShellWithInput(script, value);
  if (result.exitCode !== 0) {
    throw new Error(`Could not save the credential for "${service}": ${result.stderr.trim()}`);
  }
}

export async function deleteSecret(service: string): Promise<void> {
  // Delete returns false for an absent credential; that is success as far as callers care.
  const script = `${CRED_SHIM}
[void][JarvisCred]::Delete(${psLiteral(service)})`;
  await runPowerShell(script);
}
