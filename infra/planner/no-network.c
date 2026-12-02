/* Build-time generator for the classic BPF array read by bubblewrap. Linux x86-64 only. */
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/syscall.h>

#if !defined(__linux__) || !defined(__x86_64__) || defined(__ILP32__)
#error Unsupported planner sandbox ABI
#endif

#define LOAD(member) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, member))
#define EQ(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, yes, no)
#define RET(value) BPF_STMT(BPF_RET | BPF_K, value)
#define DENY(number, error) EQ(SYS_##number, 0, 1), RET(SECCOMP_RET_ERRNO | (error))

int main(void) {
    const struct sock_filter filter[] = {
        LOAD(arch), EQ(AUDIT_ARCH_X86_64, 1, 0), RET(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
        BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), RET(SECCOMP_RET_KILL_PROCESS),
        DENY(socket, EPERM), DENY(socketpair, EPERM), DENY(connect, EPERM), DENY(bind, EPERM),
        DENY(listen, EPERM), DENY(accept, EPERM), DENY(accept4, EPERM),
        DENY(io_uring_setup, EPERM), DENY(io_uring_enter, EPERM), DENY(io_uring_register, EPERM),
        DENY(fork, EPERM), DENY(vfork, EPERM), DENY(clone3, ENOSYS),
        /* Permit only same-process threads via clone; glibc falls back from clone3. */
        EQ(SYS_clone, 0, 3), LOAD(args[0]),
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_THREAD, 1, 0), RET(SECCOMP_RET_ERRNO | EPERM),
        RET(SECCOMP_RET_ALLOW),
    };
    return fwrite(filter, sizeof(filter), 1, stdout) != 1 || fflush(stdout) != 0;
}
