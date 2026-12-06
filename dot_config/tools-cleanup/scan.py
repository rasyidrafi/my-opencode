"""Read-only root /proc scan. Never emit process arguments or environments."""
import errno
import json
import os
import re
import sys


def scan(targets, proc='/proc'):
    identities = {}
    for target in targets:
        st = os.stat(target['path'])
        identities[(st.st_dev, st.st_ino)] = target['id']
    hits = set()

    def separate_mount(pid, path):
        # Mountinfo is in the process namespace, like the paths inspected below.
        # The most specific mount includes bind mounts nested under a FUSE mount.
        mounts = []
        with open(f'{proc}/{pid}/mountinfo') as stream:
            for line in stream:
                fields = line.split()
                device = fields[2].split(':')
                mount = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), fields[4])
                if path == mount or path.startswith(mount.rstrip('/') + '/'):
                    mounts.append((len(mount), os.makedev(int(device[0]), int(device[1]))))
        if not mounts:
            return False
        device = max(mounts)[1]
        return all(dev != device for dev, _ in identities)

    def inspect(pid, path, kind, namespace=True):
        if not path.startswith('/'):
            return
        # Resolve through the process root: inode matching also handles nspawn
        # bind mounts whose guest path differs from the host install path.
        path = path.removesuffix(' (deleted)')
        prefix = f'{proc}/{pid}/root' if namespace else ''
        while path != '/':
            try:
                st = os.stat(prefix + path)
                tool = identities.get((st.st_dev, st.st_ino))
                if tool:
                    hits.add((tool, int(pid), kind))
                    return
            except OSError as error:
                if error.errno in (errno.EACCES, errno.EPERM) and separate_mount(pid, path):
                    path = os.path.dirname(path)
                    continue
                # ENAMETOOLONG means the component cannot exist. Command lines
                # can be a single argument longer than NAME_MAX, so keep walking
                # up: a real ancestor may still be the install path.
                if error.errno not in (errno.ENOENT, errno.ESRCH, errno.ENOTDIR, errno.ENAMETOOLONG):
                    raise
            path = os.path.dirname(path)

    for pid in os.listdir(proc):
        if not pid.isdigit():
            continue
        base = f'{proc}/{pid}'
        try:
            for name in ('exe', 'cwd'):
                try:
                    inspect(pid, os.readlink(f'{base}/{name}'), name)
                except OSError as error:
                    if error.errno not in (errno.ENOENT, errno.ESRCH):
                        raise
            with open(f'{base}/cmdline', 'rb') as stream:
                for arg in stream.read().split(b'\0'):
                    inspect(pid, os.fsdecode(arg), 'argument')
            with open(f'{base}/maps') as stream:
                for line in stream:
                    fields = line.rstrip('\n').split(None, 5)
                    if len(fields) == 6:
                        inspect(pid, fields[5], 'mapped file')
            for fd in os.listdir(f'{base}/fd'):
                try:
                    inspect(pid, os.readlink(f'{base}/fd/{fd}'), 'open file')
                except OSError as error:
                    if error.errno not in (errno.ENOENT, errno.ESRCH):
                        raise
        except OSError as error:
            if error.errno not in (errno.ENOENT, errno.ESRCH):
                # Zombies have released their files and address space, but
                # their /proc/PID/fd can still return EACCES. Check again
                # here because a process may exit during inspection.
                if error.errno in (errno.EACCES, errno.EPERM):
                    try:
                        with open(f'{base}/status') as stream:
                            if any(line.startswith('State:') and line.split()[1] == 'Z'
                                   for line in stream):
                                continue
                    except OSError as status_error:
                        if status_error.errno in (errno.ENOENT, errno.ESRCH):
                            continue
                        raise
                raise
    return [dict(id=tool, pid=pid, kind=kind) for tool, pid, kind in sorted(hits)]


if __name__ == '__main__':
    if os.geteuid() != 0:
        raise SystemExit('Root access required to inspect all host and guest processes')
    print(json.dumps(scan(json.load(sys.stdin))))
