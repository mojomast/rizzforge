"""Open protected files as the operator and frame bounded bytes on stdout."""
import os
import stat
import struct
import sys


def read_input(path, limit):
    parts = path.split('/')
    if parts[0] != '' or any(part in ('', '.', '..') for part in parts[1:]):
        raise ValueError()
    flags = os.O_PATH | os.O_NOFOLLOW | os.O_DIRECTORY
    parent = os.open('/', flags)
    try:
        for component in parts[1:-1]:
            child = os.open(component, flags, dir_fd=parent)
            os.close(parent)
            parent = child
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY, dir_fd=parent)
        with os.fdopen(fd, 'rb') as stream:
            before = os.fstat(fd)
            own = before.st_uid == os.geteuid()
            legacy = os.geteuid() == 0 and (before.st_uid, before.st_gid) == (999, 999)
            if (not stat.S_ISREG(before.st_mode) or not (own or legacy) or before.st_nlink != 1 or
                    stat.S_IMODE(before.st_mode) != 0o400 or not 1 <= before.st_size <= limit):
                raise ValueError()
            data = stream.read(limit + 1)
            after = os.fstat(fd)
            if len(data) != before.st_size or before.st_ctime_ns != after.st_ctime_ns:
                raise ValueError()
        return data
    finally:
        os.close(parent)


try:
    key, grant = (read_input(path, limit) for path, limit in zip(sys.argv[1:], (1024, 8192)))
    sys.stdout.buffer.write(struct.pack('!II', len(key), len(grant)) + key + grant)
    sys.stdout.buffer.flush()
except (OSError, ValueError):
    sys.exit('Protected inputs must be absolute, symlink-free paths to stable, single-link 0400 files owned by the operator (or legacy broker files for root). Check file sizes and permissions.')
