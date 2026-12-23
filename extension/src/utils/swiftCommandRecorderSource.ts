/**
 * The C source of Codebook's command recorder. Codebook builds it for one run and puts it first on `PATH` as `swiftc`, `swift`, `xcodebuild` and `xcrun`, then starts the project's own command.
 * As `swiftc` it writes down the folder, the arguments and the environment of the call, compiles nothing, waits until Codebook accepted the call, and puts a copy of itself where the program would go: never inside the repository and never over a file. As that program it writes down how the command starts it, runs nothing, and waits; Codebook then ends the command, so nothing after that point runs. A question such as `swiftc --version` goes to the real tool.
 * One record is NUL-terminated fields: `record`, the working folder, the number of values, the role (`swiftc`, `program` or `refused`) and its values, each `NAME=value` of the environment, `end`: the format {@link parseRustRunnerRecords} reads.
 * A program the learner's own toolchain built is not restricted by macOS System Integrity Protection, which removes every `DYLD_*` variable when a protected program such as `/bin/sh` starts, so the record holds those too.
 * The names in capitals come from the compiler's command line ({@link compileSwiftCommandRecorder}).
 */
export const SWIFT_COMMAND_RECORDER_SOURCE = `/* Codebook's command recorder. Codebook builds it for one run and puts it first on PATH as swiftc, swift, xcodebuild and xcrun. */
/* As swiftc it writes down how the project's command calls the compiler, compiles nothing, and puts itself where the program would go. */
/* As that program it writes down how the command starts it, runs nothing, and waits until Codebook ends the command. */
#include <copyfile.h>
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern char **environ;

static char *buffer;
static size_t used, room;

/* Appends one NUL-terminated field to the record being built. */
static void field(const char *text) {
  size_t length = strlen(text) + 1;
  if (used + length > room) {
    room = (used + length) * 2;
    buffer = realloc(buffer, room);
    if (!buffer) _exit(71);
  }
  memcpy(buffer + used, text, length);
  used += length;
}

/* Appends one whole record with one write to the file Codebook created; nothing is created here. */
static void save(const char *role, int count, char **values) {
  char folder[PATH_MAX], number[32];
  if (!getcwd(folder, sizeof folder)) _exit(72);
  used = 0;
  field("record");
  field(folder);
  snprintf(number, sizeof number, "%d", count + 1);
  field(number);
  field(role);
  for (int i = 0; i < count; i++) field(values[i]);
  for (char **entry = environ; *entry; entry++) field(*entry);
  field("end");
  int file = open(CODEBOOK_RECORD, O_WRONLY | O_APPEND);
  struct stat status;
  if (file < 0 || fstat(file, &status) != 0 || !S_ISREG(status.st_mode)) _exit(73);
  if (write(file, buffer, used) != (ssize_t)used) _exit(74);
  close(file);
}

/* Waits until Codebook ends the command, so nothing after this call runs; ends by itself when Codebook is gone. */
static void hold(void) {
  for (int i = 0; i < CODEBOOK_HOLD_SECONDS; i++) sleep(1);
  _exit(75);
}

static void refuse(const char *reason, const char *detail) {
  char *values[2] = {(char *)reason, (char *)detail};
  save("refused", 2, values);
  hold();
}

/* Waits for the file by which Codebook accepts the recorded compile. */
static void await_acceptance(void) {
  for (int i = 0; i < CODEBOOK_HOLD_SECONDS * 100; i++) {
    if (access(CODEBOOK_ACCEPTED, F_OK) == 0) return;
    usleep(10000);
  }
  _exit(75);
}

/* Runs the real tool for a question that builds nothing, such as --version. */
static void ask_real(const char *tool, int count, char **values) {
  char **line = calloc((size_t)count + 3, sizeof *line);
  int next = 0;
  if (!line) _exit(71);
  line[next++] = "/usr/bin/xcrun";
  if (tool) line[next++] = (char *)tool;
  for (int i = 0; i < count; i++) line[next++] = values[i];
  execv(line[0], line);
  _exit(76);
}

static int is_one_of(const char *text, const char *const *words) {
  for (; *words; words++)
    if (strcmp(text, *words) == 0) return 1;
  return 0;
}

static const char *const QUESTIONS[] = {"--version", "-version", "-v", "--help", "-help", "-h", "-print-target-info", NULL};

/* A call that asks the tool something: every argument is a question. */
static int is_question(int count, char **values) {
  if (count == 0) return 0;
  for (int i = 0; i < count; i++)
    if (!is_one_of(values[i], QUESTIONS)) return 0;
  return 1;
}

static int is_inside(const char *folder, const char *path) {
  size_t length = strlen(folder);
  return strncmp(folder, path, length) == 0 && (path[length] == '/' || path[length] == 0);
}

/* Puts a copy of this recorder where the compiler would write the program, never in the repository and never over a file. */
static void place_program(const char *self, int count, char **values) {
  char target[PATH_MAX], work[PATH_MAX], parent[PATH_MAX];
  const char *output = "main";
  struct stat status;
  for (int i = 0; i + 1 < count; i++)
    if (strcmp(values[i], "-o") == 0) output = values[i + 1];
  if (strlcpy(target, output, sizeof target) >= sizeof target) refuse("output-folder", output);
  strlcpy(work, target, sizeof work);
  if (!realpath(dirname(work), parent)) refuse("output-folder", output);
  if (is_inside(CODEBOOK_WORKSPACE, parent)) refuse("output-in-repository", output);
  if (lstat(target, &status) == 0) refuse("output-exists", output);
  if (copyfile(self, target, NULL, COPYFILE_DATA | COPYFILE_EXCL) != 0) refuse("output-folder", output);
  if (chmod(target, 0700) != 0) refuse("output-folder", output);
}

static void compile(const char *self, int count, char **values) {
  if (is_question(count, values)) ask_real("swiftc", count, values);
  save("swiftc", count, values);
  await_acceptance();
  place_program(self, count, values);
  _exit(0);
}

static void project_tool(const char *tool, int count, char **values) {
  if (is_question(count, values)) ask_real(tool, count, values);
  refuse("unsupported-tool", tool);
}

/* xcrun [--sdk macosx] <tool>: the three tools are recorded or refused as if called by name, any other call goes on. */
static void developer_tool(const char *self, int count, char **values) {
  int i = 0, finds = 0;
  for (; i < count && values[i][0] == '-'; i++) {
    const char *option = values[i] + (values[i][1] == '-' ? 2 : 1);
    if (strcmp(option, "sdk") == 0 && i + 1 < count) {
      if (strncmp(values[++i], "macosx", 6) != 0) refuse("unsupported-tool", "xcrun --sdk");
    } else if (strcmp(option, "find") == 0 || strcmp(option, "f") == 0) finds = 1;
    else if (strcmp(option, "run") != 0 && strcmp(option, "r") != 0) ask_real(NULL, count, values);
  }
  if (i == count) ask_real(NULL, count, values);
  static const char *const PROJECT_TOOLS[] = {"swiftc", "swift", "xcodebuild", NULL};
  if (!is_one_of(values[i], PROJECT_TOOLS)) ask_real(NULL, count, values);
  if (finds) {
    char here[PATH_MAX];
    strlcpy(here, self, sizeof here);
    printf("%s/%s\\n", dirname(here), values[i]);
    exit(0);
  }
  if (strcmp(values[i], "swiftc") == 0) compile(self, count - i - 1, values + i + 1);
  project_tool(values[i], count - i - 1, values + i + 1);
}

int main(int count, char **values) {
  char path[PATH_MAX], copy[PATH_MAX], folder[PATH_MAX];
  uint32_t size = sizeof path;
  if (_NSGetExecutablePath(path, &size) != 0) return 70;
  strlcpy(copy, path, sizeof copy);
  if (!realpath(dirname(copy), folder)) return 70;
  /* Anywhere but in Codebook's own folder it stands in for the compiled program. */
  if (strcmp(folder, CODEBOOK_TOOLS) != 0) {
    values[0] = path;
    save("program", count, values);
    hold();
  }
  strlcpy(copy, path, sizeof copy);
  const char *name = basename(copy);
  if (strcmp(name, "swiftc") == 0) compile(path, count - 1, values + 1);
  if (strcmp(name, "xcrun") == 0) developer_tool(path, count - 1, values + 1);
  project_tool(strcmp(name, "swift") == 0 ? "swift" : "xcodebuild", count - 1, values + 1);
  return 70;
}
`
