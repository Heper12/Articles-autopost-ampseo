// Мини-SSH-сервер для тестов (ssh2.Server): exec через bash и SFTP поверх локальной ФС.
import { spawn } from 'node:child_process';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, statSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import ssh2 from 'ssh2';

const { Server, utils } = ssh2;
const { STATUS_CODE } = utils.sftp;

const attrs = (stat) => ({ mode: stat.mode, uid: stat.uid, gid: stat.gid, size: stat.size, atime: Math.floor(stat.atimeMs / 1000), mtime: Math.floor(stat.mtimeMs / 1000) });

export function startSshServer({ home = '/' } = {}) {
  const host = utils.generateKeyPairSync('ed25519');
  const user = utils.generateKeyPairSync('ed25519');
  const allowed = utils.parseKey(user.public);
  const commands = [];
  const server = new Server({ hostKeys: [host.private] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && ctx.key.algo === allowed.type && Buffer.compare(ctx.key.data, allowed.getPublicSSH()) === 0) return ctx.accept();
      if (ctx.method === 'password' && ctx.password === 'secret-pass') return ctx.accept();
      ctx.reject(['publickey', 'password']);
    }).on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (acceptExec, _reject, info) => {
          commands.push(info.command);
          const stream = acceptExec();
          const child = spawn('bash', ['-c', info.command], { cwd: home });
          stream.pipe(child.stdin).on('error', () => {});
          child.stdin.on('error', () => {});
          child.stdout.pipe(stream, { end: false });
          child.stderr.pipe(stream.stderr, { end: false });
          child.on('close', (code) => { stream.exit(code ?? 0); stream.end(); });
          stream.on('close', () => child.kill('SIGKILL'));
        });
        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const handles = new Map();
          let next = 0;
          const handle = (value) => { const id = Buffer.alloc(4); id.writeUInt32BE(next++); handles.set(id.toString('hex'), value); return id; };
          const get = (buf) => handles.get(buf.toString('hex'));
          const fail = (id, error) => sftp.status(id, error?.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : STATUS_CODE.FAILURE);
          const abs = (path) => resolve(home, path);
          sftp.on('OPEN', (id, path, flags) => {
            path = abs(path);
            try { sftp.handle(id, handle({ fd: openSync(path, utils.sftp.flagsToString(flags)) })); } catch (error) { fail(id, error); }
          }).on('READ', (id, h, offset, length) => {
            const buf = Buffer.alloc(length);
            const n = readSync(get(h).fd, buf, 0, length, offset);
            if (!n) sftp.status(id, STATUS_CODE.EOF); else sftp.data(id, buf.subarray(0, n));
          }).on('WRITE', (id, h, offset, data) => {
            writeSync(get(h).fd, data, 0, data.length, offset); sftp.status(id, STATUS_CODE.OK);
          }).on('FSTAT', (id, h) => sftp.attrs(id, attrs(fstatSync(get(h).fd))))
            .on('STAT', (id, path) => { path = abs(path); try { sftp.attrs(id, attrs(statSync(path))); } catch (error) { fail(id, error); } })
            .on('LSTAT', (id, path) => { path = abs(path); try { sftp.attrs(id, attrs(lstatSync(path))); } catch (error) { fail(id, error); } })
            .on('CLOSE', (id, h) => { const value = get(h); if (value?.fd !== undefined) closeSync(value.fd); handles.delete(h.toString('hex')); sftp.status(id, STATUS_CODE.OK); })
            .on('REALPATH', (id, path) => { try { const real = realpathSync(resolve(home, path)); sftp.name(id, [{ filename: real, longname: real, attrs: {} }]); } catch (error) { fail(id, error); } })
            .on('OPENDIR', (id, path) => { path = abs(path); try { sftp.handle(id, handle({ dir: path, names: readdirSync(path), done: false })); } catch (error) { fail(id, error); } })
            .on('READDIR', (id, h) => {
              const value = get(h);
              if (value.done) return sftp.status(id, STATUS_CODE.EOF);
              value.done = true;
              sftp.name(id, value.names.map((name) => ({ filename: name, longname: name, attrs: attrs(lstatSync(resolve(value.dir, name))) })));
            })
            .on('MKDIR', (id, path) => { path = abs(path); try { mkdirSync(path); sftp.status(id, STATUS_CODE.OK); } catch (error) { fail(id, error); } })
            .on('SETSTAT', (id) => sftp.status(id, STATUS_CODE.OK)).on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
        });
      });
    });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ port: server.address().port, privateKey: user.private, commands, close: () => server.close() })));
}
