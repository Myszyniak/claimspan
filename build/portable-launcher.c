#include <dlfcn.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int show_launch_error(const char *message) {
    void *gtk = dlopen("libgtk-3.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (gtk == NULL) return 1;

    int (*init_check)(int *, char ***) = dlsym(gtk, "gtk_init_check");
    void *(*message_dialog)(void *, int, int, int, const char *, ...) = dlsym(gtk, "gtk_message_dialog_new");
    void (*set_title)(void *, const char *) = dlsym(gtk, "gtk_window_set_title");
    int (*run_dialog)(void *) = dlsym(gtk, "gtk_dialog_run");
    if (!init_check || !message_dialog || !set_title || !run_dialog || !init_check(NULL, NULL)) return 1;

    enum { modal = 1, error = 3, close_button = 2 };
    void *dialog = message_dialog(NULL, modal, error, close_button, "%s", message);
    if (dialog == NULL) return 1;
    set_title(dialog, "claimspan");
    run_dialog(dialog);
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 3 && strcmp(argv[1], "--show-launch-error") == 0) return show_launch_error(argv[2]);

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
