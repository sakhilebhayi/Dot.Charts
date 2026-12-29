<?php

/*
 * One person's watchlist has room for five more, and six screens add to it at the same moment, each from its own process.
 * Every screen also adds the same instrument. Nobody may be answered with an error, the list may not pass its limit, and the shared instrument is
 * there once. It commits rows: never for a real database.
 */

use App\Models\User;
use App\Models\WatchlistItem;
use Illuminate\Contracts\Console\Kernel as Console;
use Illuminate\Contracts\Http\Kernel as Http;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\Process\Process;

require __DIR__.'/../../vendor/autoload.php';
$app = require __DIR__.'/../../bootstrap/app.php';
$app->make(Console::class)->bootstrap();
// Laravel shows an error it was not expecting and then ends with success: here that has to count as a failure.
set_exception_handler(function (Throwable $e): void {
    fwrite(STDERR, 'FAIL '.$e::class.': '.$e->getMessage().' at '.$e->getFile().':'.$e->getLine()."\n");
    exit(1);
});

const SCREENS = 6;
const ROUNDS = 6;

if (($argv[1] ?? '') === 'work') {
    [$screen, $userId, $at] = [(int) $argv[2], (int) $argv[3], (float) $argv[4]];
    $user = User::findOrFail($userId);
    $http = $app->make(Http::class);
    $said = [];
    usleep((int) max(0, ($at - microtime(true)) * 1e6));
    foreach (['SHARED', "S{$screen}A", "S{$screen}B"] as $symbol) {
        $app->forgetScopedInstances();
        Auth::guard('sanctum')->setUser($user);
        $request = Request::create('/api/watchlist', 'POST', [], [], [], ['HTTP_ACCEPT' => 'application/json', 'CONTENT_TYPE' => 'application/json'], json_encode(['symbol' => $symbol, 'asset_class' => 'equity']));
        $response = $http->handle($request);
        $why = isset($response->exception) ? preg_replace('/\d+/', 'N', mb_substr($response->exception->getMessage(), 0, 200)) : '';
        $said[] = trim($response->getStatusCode().' '.$why);
    }
    echo "\nDID".json_encode($said);
    exit(0);
}

$bad = 0;
for ($round = 1; $round <= ROUNDS; $round++) {
    $user = User::factory()->create(['email' => 'race-'.str()->uuid().'@example.test']);
    for ($i = 0; $i < WatchlistItem::MAX_PER_ACCOUNT - 5; $i++) {
        WatchlistItem::create(['user_id' => $user->id, 'symbol' => 'H'.$i, 'asset_class' => 'equity']);
    }
    $at = microtime(true) + 1.2;
    $all = array_map(fn (int $n): Process => new Process([PHP_BINARY, __FILE__, 'work', (string) $n, (string) $user->id, (string) $at],
        env: ['APP_ENV' => 'testing', 'CACHE_STORE' => 'array', 'SESSION_DRIVER' => 'array', 'QUEUE_CONNECTION' => 'sync'], timeout: 60), range(1, SCREENS));
    array_walk($all, fn (Process $p) => $p->start());
    array_walk($all, fn (Process $p) => $p->wait());
    $answers = [];
    foreach ($all as $process) {
        array_push($answers, ...(json_decode((string) last(explode("\nDID", $process->getOutput())), true) ?? ['died: '.mb_substr($process->getOutput().$process->getErrorOutput(), 0, 300)]));
    }
    $held = WatchlistItem::where('user_id', $user->id)->count();
    $shared = WatchlistItem::where('user_id', $user->id)->where('symbol', 'SHARED')->count();
    $wrong = array_filter($answers, fn (string $a) => ! in_array($a, ['200', '201', '422'], true));
    $ok = $held === WatchlistItem::MAX_PER_ACCOUNT && $shared === 1 && $wrong === [];
    $bad += $ok ? 0 : 1;
    echo $ok ? 'ok   ' : 'FAIL ', $held, ' of ', WatchlistItem::MAX_PER_ACCOUNT, ' held, shared ', $shared, ' time(s), ', json_encode(array_count_values($answers)), "\n";
}
exit($bad ? 1 : 0);
