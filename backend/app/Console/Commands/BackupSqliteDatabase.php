<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use SQLite3;
use Symfony\Component\Process\PhpExecutableFinder;
use Symfony\Component\Process\Process;

/**
 * Nightly copy of the production SQLite file, same shape as Dot.Central's
 * central:backup-database: the SQLite online backup API gives a consistent
 * copy even with writers active, the newest N dated copies are kept, and
 * MariaDB gets a checked dump instead. The command is a no-op on any other driver. The copy lands in
 * storage/backups, outside the web root; copying it off the host is a
 * separate step (see the deploy README).
 */
class BackupSqliteDatabase extends Command
{
    protected $signature = 'charts:backup-database {--keep=14 : How many dated copies to keep}';

    protected $description = 'Copy the SQLite database to storage/backups with the SQLite online backup API, keeping the newest N copies.';

    public function handle(): int
    {
        if (in_array(DB::connection()->getDriverName(), ['mysql', 'mariadb'], true)) {
            return $this->copyMariadb();
        }

        if (config('database.default') !== 'sqlite') {
            $this->warn('Database connection is not sqlite or MariaDB; nothing to back up.');

            return self::SUCCESS;
        }

        $source = (string) config('database.connections.sqlite.database');

        if ($source === ':memory:' || ! is_file($source)) {
            $this->warn("No SQLite file at {$source}; nothing to back up.");

            return self::SUCCESS;
        }

        $directory = storage_path('backups');

        if (! is_dir($directory) && ! mkdir($directory, 0750, true) && ! is_dir($directory)) {
            $this->error("Cannot create {$directory}.");

            return self::FAILURE;
        }

        $target = $directory.'/charts-'.now()->format('Y-m-d').'.sqlite';

        DB::connection('sqlite')->getPdo();

        if (class_exists(SQLite3::class)) {
            $from = new SQLite3($source, SQLITE3_OPEN_READONLY);
            $to = new SQLite3($target);
            $copied = $from->backup($to);
            $to->close();
            $from->close();

            if (! $copied) {
                $this->error('SQLite backup API reported failure.');

                return self::FAILURE;
            }
        } elseif (! copy($source, $target)) {
            $this->error("Could not copy {$source} to {$target}.");

            return self::FAILURE;
        }

        $this->prune($directory, max(1, (int) $this->option('keep')));

        $this->info('Backup written to '.$target.' ('.number_format((float) filesize($target)).' bytes)');

        return self::SUCCESS;
    }

    /** The same checked copy a deploy makes: read back to the end, with every table in it, or no copy at all. */
    private function copyMariadb(): int
    {
        $directory = storage_path('backups');
        if (! is_dir($directory) && ! mkdir($directory, 0750, true) && ! is_dir($directory)) {
            $this->error("Cannot create {$directory}.");

            return self::FAILURE;
        }

        $target = $directory.'/charts-'.now()->format('Y-m-d').'.sql.gz';
        $partial = $target.'.part'; // a copy that fails leaves an earlier one of the same day alone
        $connection = DB::connection()->getConfig();
        $process = new Process([(new PhpExecutableFinder)->find() ?: 'php', base_path('scripts/deploy/mariadb-copy.php')], base_path(), [
            'DEPLOY_PATH' => base_path(),
            'OUT' => $partial,
            'DB_CONNECTION' => 'mariadb',
            'DB_DATABASE' => (string) ($connection['database'] ?? ''),
            'DB_USERNAME' => (string) ($connection['username'] ?? ''),
            'DB_PASSWORD' => (string) ($connection['password'] ?? ''),
            'DB_HOST' => (string) ($connection['host'] ?? ''),
            'DB_PORT' => (string) ($connection['port'] ?? ''),
            'DB_SOCKET' => (string) ($connection['unix_socket'] ?? ''),
        ]);
        $process->setTimeout(600);

        if ($process->run() !== 0 || ! rename($partial, $target)) {
            $this->error('The database copy failed: '.(trim($process->getErrorOutput()) ?: 'the copy could not be made'));

            return self::FAILURE;
        }

        $this->prune($directory, max(1, (int) $this->option('keep')), 'sql.gz');
        $this->info('Backup written to '.$target.' ('.trim($process->getOutput()).' tables, read back to the end)');

        return self::SUCCESS;
    }

    private function prune(string $directory, int $keep, string $kind = 'sqlite'): void
    {
        $files = glob($directory.'/charts-*.'.$kind) ?: [];
        rsort($files);

        foreach (array_slice($files, $keep) as $old) {
            @unlink($old);
        }
    }
}
