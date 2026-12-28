<?php

namespace Tests\Feature;

use App\Models\User;
use App\Models\WatchlistItem;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request as ClientRequest;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class ChartingApiTest extends TestCase
{
    use RefreshDatabase;

    private function signedIn(?User $user = null): static
    {
        $user ??= User::factory()->create();

        return $this->withHeader('Authorization', 'Bearer '.$user->createToken('api')->plainTextToken);
    }

    public function test_the_charting_api_is_for_signed_in_people_only(): void
    {
        $this->getJson('/api/market/candles?symbol=AAPL')->assertStatus(401);
        $this->getJson('/api/watchlist')->assertStatus(401);
        $this->postJson('/api/watchlist', ['symbol' => 'AAPL', 'asset_class' => 'equity'])->assertStatus(401);
        $this->deleteJson('/api/watchlist/1')->assertStatus(401);
    }

    public function test_candles_are_passed_through_from_the_price_service(): void
    {
        Http::fake(['*/candles*' => Http::response([
            'symbol' => 'BTC/USDT', 'asset_class' => 'crypto', 'interval' => '1m', 'source' => 'Binance', 'delayed' => false,
            'as_of' => 1765000000, 'candles' => [['time' => 1765000000, 'open' => 1, 'high' => 2, 'low' => 0.5, 'close' => 1.5, 'volume' => 10]],
        ])]);

        $this->signedIn()->getJson('/api/market/candles?symbol=BTC/USDT&asset_class=crypto&interval=1m&limit=200')
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('result.source', 'Binance')
            ->assertJsonPath('result.candles.0.close', 1.5);

        Http::assertSent(fn (ClientRequest $r) => $r['symbol'] === 'BTC/USDT' && $r['asset_class'] === 'crypto'
            && $r['interval'] === '1m' && (int) $r['limit'] === 200);
    }

    public function test_bad_candle_requests_never_reach_the_price_service(): void
    {
        Http::fake();
        $as = $this->signedIn();

        $as->getJson('/api/market/candles')->assertStatus(422);
        $as->getJson('/api/market/candles?symbol='.urlencode('AAPL;rm'))->assertStatus(422);
        $as->getJson('/api/market/candles?symbol=AAPL&interval=3m')->assertStatus(422);
        $as->getJson('/api/market/candles?symbol=AAPL&limit=5000')->assertStatus(422);
        $as->getJson('/api/market/candles?symbol=AAPL&asset_class=bonds')->assertStatus(422);

        Http::assertNothingSent();
    }

    public function test_a_price_service_failure_is_a_plain_503(): void
    {
        Http::fake(['*/candles*' => Http::response(['detail' => "No market data for 'NOPE' at 1d."], 422)]);

        $this->signedIn()->getJson('/api/market/candles?symbol=NOPE')
            ->assertStatus(503)
            ->assertJsonPath('success', false)
            ->assertJsonPath('error', "No market data for 'NOPE' at 1d.");
    }

    public function test_a_person_keeps_their_own_watchlist(): void
    {
        $user = User::factory()->create();
        $as = $this->signedIn($user);

        $id = $as->postJson('/api/watchlist', ['symbol' => 'aapl', 'asset_class' => 'equity'])
            ->assertCreated()->assertJsonPath('symbol', 'AAPL')->json('id');
        // Adding the same instrument again answers with the one already there.
        $as->postJson('/api/watchlist', ['symbol' => 'AAPL', 'asset_class' => 'equity'])->assertOk()->assertJsonPath('id', $id);
        $as->postJson('/api/watchlist', ['symbol' => 'BTC/USDT', 'asset_class' => 'crypto'])->assertCreated();

        $as->getJson('/api/watchlist')->assertOk()->assertJsonCount(2, 'items')->assertJsonPath('items.0.symbol', 'AAPL');

        $as->deleteJson("/api/watchlist/{$id}")->assertOk();
        $this->assertDatabaseMissing('watchlist_items', ['id' => $id]);
    }

    public function test_one_account_never_sees_or_removes_anothers_watchlist(): void
    {
        $mine = WatchlistItem::create(['user_id' => User::factory()->create()->id, 'symbol' => 'TSLA', 'asset_class' => 'equity']);
        $other = $this->signedIn();

        $other->getJson('/api/watchlist')->assertOk()->assertJsonCount(0, 'items');
        $other->deleteJson("/api/watchlist/{$mine->id}")->assertStatus(404);
        $this->assertDatabaseHas('watchlist_items', ['id' => $mine->id]);
    }

    public function test_the_watchlist_refuses_bad_input_and_stops_at_its_limit(): void
    {
        $user = User::factory()->create();
        $as = $this->signedIn($user);

        $as->postJson('/api/watchlist', ['symbol' => '<script>', 'asset_class' => 'equity'])->assertStatus(422);
        $as->postJson('/api/watchlist', ['symbol' => 'AAPL', 'asset_class' => 'bonds'])->assertStatus(422);

        foreach (range(1, WatchlistItem::MAX_PER_ACCOUNT) as $n) {
            WatchlistItem::create(['user_id' => $user->id, 'symbol' => "S{$n}", 'asset_class' => 'equity']);
        }
        $as->postJson('/api/watchlist', ['symbol' => 'ONEMORE', 'asset_class' => 'equity'])
            ->assertStatus(422)->assertJsonPath('error', 'Your watchlist is full (50 instruments). Remove one to add another.');
    }

    public function test_signing_in_can_return_to_the_charting_page(): void
    {
        $pattern = collect(config('dotsso'))->flatten()->first(fn ($v) => is_string($v) && str_contains($v, 'strategy-builder'));

        $this->assertNotNull($pattern);
        $this->assertSame(1, preg_match($pattern, '/charting.html?symbol=AAPL&tf=1h'));
    }

    public function test_adding_to_the_watchlist_first_waits_for_the_same_person_s_other_screens(): void
    {
        $as = $this->signedIn();
        $statements = [];
        DB::listen(function ($query) use (&$statements): void {
            $statements[] = str_replace('`', '"', $query->sql);
        });

        $as->postJson('/api/watchlist', ['symbol' => 'AAPL', 'asset_class' => 'equity'])->assertCreated();

        $statements = array_values(array_filter($statements, fn (string $sql): bool => str_contains($sql, 'watchlist_items') || str_starts_with($sql, 'update "users"')));
        $this->assertStringStartsWith('update "users"', $statements[0], 'the turn is taken before the list is read');
        $this->assertStringStartsWith('insert into "watchlist_items"', (string) end($statements));
    }
}
