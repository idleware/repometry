import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { ToolInvocation, ToolResult, ToolRunner } from '@repometry/core/internal/ports/tool-runner.js';
import { toolEnvironment } from '@repometry/tool-process';
import { toolFailure } from './failure.js';
import { validateToolInvocation, writeToolSnapshot } from './tool-snapshot.js';

const docker = promisify(execFile);
const dockerVariables = ['XDG_CONFIG_HOME', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT',
  'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'SSH_AUTH_SOCK'];
export const dockerEnvironment = () => toolEnvironment(dockerVariables);
const defaultMemoryBytes = 1024 * 1024 * 1024;
const defaultPids = 128;
const proxyOverrides = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY']
  .flatMap(name => ['--env', `${name}=`, '--env', `${name.toLowerCase()}=`]);

interface DockerToolLimits {
  readonly memoryBytes?: number;
  readonly pidsLimit?: number;
}

export class DockerToolRunner implements ToolRunner {
  readonly network = 'none';
  readonly implementation: string;
  private readonly limits: readonly string[];

  constructor(private readonly image: string, { memoryBytes = defaultMemoryBytes, pidsLimit = defaultPids }: DockerToolLimits = {}) {
    if (!image || /[\s\0]/.test(image)) throw new Error('A locally available Docker image is required');
    if ([memoryBytes, pidsLimit].some(value => !Number.isSafeInteger(value) || value < 1)) {
      throw new Error('Docker memory and process limits must be positive integers');
    }
    this.limits = ['--memory', String(memoryBytes), '--cpus', '2', '--pids-limit', String(pidsLimit)];
    this.implementation = JSON.stringify(['docker-tool-runner/v2', image, this.limits]);
  }

  async run(invocation: ToolInvocation): Promise<ToolResult> {
    validateToolInvocation(invocation);
    const [command, ...args] = invocation.argv;
    const directory = await mkdtemp(join(tmpdir(), 'repometry-tool-'));
    const container = `repometry-tool-${randomUUID()}`;
    try {
      await writeToolSnapshot(directory, invocation.files);
      const mount = `type=bind,"source=${directory.replaceAll('"', '""')}",target=/snapshot,readonly`;
      const uid = process.getuid?.();
      const gid = process.getgid?.();
      const user = uid === undefined || gid === undefined ? [] : ['--user', `${uid}:${gid}`];
      let result: ToolResult;
      try {
        result = await runTool([
          'run', '--rm', '--name', container, '--interactive', '--pull', 'never', '--network', 'none', '--read-only',
          '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--tmpfs', '/tmp:rw,nosuid,nodev', '--env', 'HOME=/tmp',
          ...this.limits, ...user, ...proxyOverrides,
          '--mount', mount, '--workdir', '/snapshot', '--entrypoint', command!, '--', this.image, ...args,
        ], invocation);
      } catch (error) {
        // Without a docker executable nothing was started, and a failed removal would hide this error.
        if (!dockerAbsent(error)) await removeContainer(container);
        throw error;
      }
      if ([125, 126, 127].includes(result.exitCode)) {
        throw new Error(toolFailure(`Docker could not start the tool (exit code ${result.exitCode})`, result.stderr));
      }
      return result;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function dockerAbsent(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}

function runTool(args: readonly string[], { stdin, timeoutMs, maxOutputBytes }: ToolInvocation): Promise<ToolResult> {
  return new Promise((resolve, reject) => {
    const child = execFile('docker', args, { env: dockerEnvironment(), encoding: 'buffer', timeout: timeoutMs, maxBuffer: maxOutputBytes, killSignal: 'SIGKILL' },
      (error, stdout, stderr) => {
        if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || stdout.length + stderr.length > maxOutputBytes) {
          reject(new Error('Tool exceeded the output limit'));
        } else if (error?.killed) {
          reject(new Error('Tool timed out'));
        } else if (error && typeof error.code !== 'number') {
          reject(new Error('Could not run the Docker tool', { cause: error }));
        } else {
          resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
        }
      });
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdin);
  });
}

async function removeContainer(container: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await docker('docker', ['rm', '-f', '-v', container], { env: dockerEnvironment(), timeout: 5_000, maxBuffer: 16_384 });
      return;
    } catch (error) {
      const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
      if (stderr.includes('No such container')) return;
      if (attempt === 4 || !stderr.includes(`removal of container ${container} is already in progress`)) {
        throw new Error('Could not confirm Docker tool cleanup', { cause: error });
      }
      await delay(100);
    }
  }
}
