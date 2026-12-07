#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    char executable[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", executable, sizeof(executable) - 1);
    if (length < 0 || (size_t)length == sizeof(executable) - 1) {
        fputs("Unable to locate the claimspan portable folder.\n", stderr);
        return 1;
    }
    executable[length] = '\0';
    char *basename = strrchr(executable, '/');
    if (basename == NULL || (size_t)(basename - executable) + sizeof("/launch.sh") > sizeof(executable)) return 1;
    strcpy(basename, "/launch.sh");
    char **arguments = calloc((size_t)argc + 2, sizeof(*arguments));
    if (arguments == NULL) return 1;
    arguments[0] = "/bin/sh";
    arguments[1] = executable;
    for (int i = 1; i < argc; ++i) arguments[i + 1] = argv[i];
    execv(arguments[0], arguments);
    perror("Unable to open the claimspan portable launcher");
    free(arguments);
    return 1;
}
