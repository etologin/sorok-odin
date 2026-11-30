#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

constexpr int FeatureCount = 156, PartnershipFeatures = 172, ActionCount = 69;
constexpr int Hidden1 = 128, Hidden2 = 96, Hidden3 = 64;
constexpr int SamplesPerPhase = 2;
constexpr uint16_t FullSuit = (1 << 13) - 1;
using Hand = std::array<uint16_t, 4>;
using Features = std::array<int8_t, PartnershipFeatures>;
using Seats = std::array<int, 4>;

struct Random {
  uint64_t state;
  uint32_t next() {
    state += 0x9e3779b97f4a7c15ULL;
    uint64_t n = state;
    n = (n ^ (n >> 30)) * 0xbf58476d1ce4e5b9ULL;
    n = (n ^ (n >> 27)) * 0x94d049bb133111ebULL;
    return uint32_t((n ^ (n >> 31)) >> 32);
  }
  int below(uint32_t bound) {return int((uint64_t(next()) * bound) >> 32);}
};

int next(int seat) {return (seat + 1) & 3;}
int partner(int seat) {return (seat + 2) & 3;}
int suit(int card) {return card / 13;}
int rank(int card) {return card % 13 + 2;}
uint16_t bit(int card) {return uint16_t(1 << (card % 13));}
int bidValue(int bid) {return bid * (bid >= 10 ? 3 : bid >= 7 ? 2 : 1);}
int minimum(int score) {return std::clamp(score / 10, 2, 13);}
int matchWinner(const Seats &scores) {
  auto winningTotal = [&](int seat) {
    int a = scores[seat], b = scores[seat + 2];
    return std::max(a, b) >= 41 && std::min(a, b) > 0 ? a + b : -100000;
  };
  int left = winningTotal(0), right = winningTotal(1);
  return left == right ? -1 : int(right > left);
}

int toWin(const Seats &scores, int team) {
  const int a = scores[team], b = scores[team + 2];
  return std::max(0, 41 - std::max(a, b)) + std::max(0, 1 - std::min(a, b));
}

struct Board {
  struct Trick {Seats cards; int leader, winner;};
  Seats scores{}, bids{}, taken{}, voids{}, shown{-1, -1, -1, -1};
  Hand remaining{FullSuit, FullSuit, FullSuit, FullSuit};
  std::array<float, 4> importance{}, roles{};
  Seats rolePriority{};
  std::array<Trick, 4> history{};
  int dealer = 0, trump = -1, lead = -1, top = -1, winner = -1, played = 0, round = 0, left = 13;
  void reset(int newDealer) {
    dealer = newDealer;
    ++round;
    bids = taken = voids = {};
    shown.fill(-1);
    remaining.fill(FullSuit);
    trump = lead = top = winner = -1;
    played = 0;
    left = 13;
  }
  int apply(int seat, int card, bool partnership) {
    int color = suit(card);
    remaining[color] &= ~bit(card);
    shown[seat] = card;
    if (!played) lead = color;
    if (color != lead) voids[seat] |= 1 << lead;
    if (!played || (suit(top) == color ? card > top : color == trump)) {top = card; winner = seat;}
    if (++played < 4) return next(seat);
    if (partnership) history[(13 - left) % 4] = {shown, next(seat), winner};
    ++taken[winner];
    --left;
    played = 0;
    lead = top = -1;
    shown.fill(-1);
    return winner;
  }

  void assignRoles() {
    for (int team = 0; team < 2; ++team) {
      int leader = scores[team] >= scores[team + 2] ? team : team + 2;
      int helper = partner(leader), gap = std::clamp(scores[leader] - scores[helper] - 10, 0, 15);
      int stake = bidValue(bids[helper]);
      bool needsSupport = scores[helper] - stake <= 0 && scores[helper] + stake > 0;
      rolePriority[leader] = needsSupport ? -gap : gap;
      rolePriority[helper] = -rolePriority[leader];
      roles[leader] = 1 + gap / 15.0f * (needsSupport ? -.20f : .34f);
      roles[helper] = 1 + gap / 15.0f * (needsSupport ? .36f : -.22f);
    }
  }

  void weighContracts() {
    std::array<float, 16> grades;
    for (int mask = 0; mask < 16; ++mask) {
      Seats projected = scores;
      for (int seat = 0; seat < 4; ++seat) {
        projected[seat] += bidValue(bids[seat]) * ((mask & (1 << seat)) ? 1 : -1);
      }
      const int winner = matchWinner(projected);
      const int gap = toWin(projected, 1) - toWin(projected, 0);
      grades[mask] = winner < 0 ? float(gap) / (18 + std::abs(gap)) : winner == 0 ? 1.5f : -1.5f;
    }
    float total = 0;
    for (int seat = 0; seat < 4; ++seat) {
      const int mask = 1 << seat;
      float impact = 0;
      for (int outcome = 0; outcome < 16; ++outcome) {
        if (!(outcome & mask)) impact += std::abs(grades[outcome | mask] - grades[outcome]);
      }
      importance[seat] = impact;
      total += impact;
    }
    for (float &impact : importance) impact = std::clamp(1.4f * std::sqrt(4 * impact / std::max(.01f, total)), .45f, 2.8f);
  }
};

struct Signals {
  Seats leads{}, discards{};
  std::array<int, 4> missed{-1, -1, -1, -1};
};

Signals publicSignals(const Board &board, int seat) {
  Signals signals;
  const int friendSeat = partner(seat), completed = 13 - board.left, count = std::min(completed, 4);
  for (int i = 0; i < count; ++i) {
    const auto &trick = board.history[(completed - count + i) % 4];
    const int lead = suit(trick.cards[trick.leader]), discarded = suit(trick.cards[friendSeat]);
    if (trick.leader == friendSeat && !(board.voids[friendSeat] & (1 << lead))) signals.leads[lead] += i + 1;
    else if (discarded != lead && discarded != board.trump) signals.discards[discarded] += i + 1;
    if ((trick.winner & 1) != (seat & 1) && suit(trick.cards[trick.winner]) == lead)
      signals.missed[i] = trick.cards[trick.winner];
  }
  return signals;
}

Features encode(const Board &board, const Hand &hand, int seat, int phase, bool partnership) {
  Features row{};
  for (int s = 0; s < 4; ++s) for (int r = 0; r < 13; ++r) {
    const int id = s * 13 + r;
    if (hand[s] & (1 << r)) row[id] = 16;
    if (!(board.remaining[s] & (1 << r))) row[52 + id] = 16;
  }
  for (int rel = 0; rel < 4; ++rel) {
    int i = (seat + rel) & 3, offset = 120 + 5 * rel;
    for (int color = 0; color < 4; ++color) if (board.voids[i] & (1 << color)) row[104 + 4 * rel + color] = 16;
    row[offset] = int8_t(std::clamp(board.scores[i] / 3, -32, 48));
    row[offset + 1] = int8_t(board.bids[i]);
    row[offset + 2] = int8_t(board.taken[i]);
    if (board.shown[i] >= 0) {
      row[offset + 3] = int8_t(rank(board.shown[i]) - 1);
      row[offset + 4] = int8_t((suit(board.shown[i]) + 1) * 4);
    }
  }
  row[140 + ((board.dealer - seat + 4) & 3)] = 16;
  if (board.trump >= 0) row[144 + board.trump] = 16;
  if (board.lead >= 0) row[148 + board.lead] = 16;
  row[152 + phase] = 16;
  row[155] = int8_t(board.played * 4);
  if (partnership && phase == 2) {
    const auto signals = publicSignals(board, seat);
    for (int color = 0; color < 4; ++color) {
      row[156 + color] = int8_t(signals.leads[color]);
      row[160 + color] = int8_t(signals.discards[color]);
      for (int missed : signals.missed) {
        if (missed >= 0 && suit(missed) == color && (hand[color] & ~((bit(missed) << 1) - 1))) row[164 + color] += 4;
      }
      row[168 + color] = int8_t(board.rolePriority[(seat + color) & 3]);
    }
  }
  return row;
}

struct Network {
  std::vector<float> weights;
  int features;
  Network(const char *file, int inputs) : features(inputs) {
    if (!file) return;
    int size = (features + 1) * Hidden1 + (Hidden1 + 1) * Hidden2 + (Hidden2 + 1) * Hidden3 + (Hidden3 + 1) * 2 * ActionCount;
    weights.resize(size);
    std::ifstream input(file, std::ios::binary);
    if (!input.read(reinterpret_cast<char *>(weights.data()), size * sizeof(float)) || input.peek() != EOF) {
      throw std::runtime_error("Invalid network weights file");
    }
  }
  const float *layer(const float *parameters, const float *input, int inSize, float *output, int size) const {
    for (int i = 0; i < size; ++i) {
      float value = parameters[inSize];
      for (int k = 0; k < inSize; ++k) value += parameters[k] * input[k];
      output[i] = std::max(0.0f, value);
      parameters += inSize + 1;
    }
    return parameters;
  }
  int choose(const Features &row, const int *options, int count) const {
    alignas(32) float input[PartnershipFeatures], first[Hidden1], second[Hidden2], third[Hidden3];
    for (int i = 0; i < features; ++i) input[i] = row[i] / 16.0f;
    const float *out = layer(weights.data(), input, features, first, Hidden1);
    out = layer(out, first, Hidden1, second, Hidden2);
    out = layer(out, second, Hidden2, third, Hidden3);
    int best = options[0];
    float top = -1e10f;
    for (int i = 0; i < count; ++i) {
      auto logit = [&](int index) {
        const float *parameters = out + index * (Hidden3 + 1);
        float value = parameters[Hidden3];
        for (int k = 0; k < Hidden3; ++k) value += parameters[k] * third[k];
        return 1.0f / (1.0f + std::exp(-value));
      };
      int action = options[i];
      float value = logit(action) + .42f * logit(ActionCount + action);
      if (value > top) {top = value; best = action;}
    }
    return best;
  }
};

float handStrength(const Hand &hand, int trump) {
  int trumps = std::popcount(hand[trump]);
  float score = -.68f + .56f * trumps + .24f * ((hand[trump] >> 9) & 1 ? 1 : 0)
    + .48f * ((hand[trump] >> 10) & 1) + .72f * ((hand[trump] >> 11) & 1) + .96f * ((hand[trump] >> 12) & 1);
  for (int color = 0; color < 4; ++color) if (color != trump) {
    uint16_t mask = hand[color];
    score += .93f * ((mask >> 12) & 1) + .62f * ((mask >> 11) & 1) + .35f * ((mask >> 10) & 1);
    score += std::max(0, 2 - std::popcount(mask)) * (-.38f + .15f * trumps);
  }
  return score;
}

struct Example {
  std::array<int8_t, PartnershipFeatures + 3> row{};
  int seat = 0, round = 0;
};

class Match {
  std::array<Hand, 4> hands{};
  Board board;
  Random cards, decisions;
  const Network &network;
  std::array<int, 3> observations{};
  std::array<Example, 3 * SamplesPerPhase> examples{};
  bool trace, scorePlay, partnership;

  int legalBids(int seat, int *options, int alreadyBid) const {
    const int required = minimum(board.scores[seat]);
    const bool canRedeal = scorePlay && seat == board.dealer && alreadyBid + bidValue(required) < 11;
    const int ally = partner(seat), rival = next(seat);
    const int rivalPoints = bidValue(board.bids[rival]) + bidValue(board.bids[partner(rival)]);
    int count = 0;
    for (int bid = required; bid <= 13; ++bid) {
      if (canRedeal && alreadyBid + bidValue(bid) >= 11 && bidValue(board.bids[ally]) + bidValue(bid) <= rivalPoints) {
        Seats projected = board.scores;
        for (int i = 0; i < 4; ++i) projected[i] += bidValue(i == seat ? bid : board.bids[i]);
        if (matchWinner(projected) != (seat & 1)) continue;
      }
      options[count++] = 55 + bid;
    }
    return count;
  }

  int heuristic(const Hand &hand, const int *options, int count, int seat, int phase) {
    if (count == 1) return options[0];
    const int companion = partner(seat);
    if (phase == 1) {
      const float variation[] = {-.55f, -.15f, .16f, .49f};
      float accuracy = handStrength(hand, board.trump), preference = variation[(seat + board.round) & 3];
      if (board.scores[companion] >= 36 && board.scores[seat] <= 2) preference -= .3f;
      if (board.bids[companion] >= 5 && board.scores[companion] > 0) preference -= .25f;
      if (scorePlay && board.bids[next(seat)] && board.bids[(seat + 3) & 3] && board.bids[companion]) {
        preference -= std::clamp((toWin(board.scores, 1 - (seat & 1)) - toWin(board.scores, seat & 1)) / 25.0f, 0.0f, .65f);
      }
      const int target = 55 + int(std::floor(accuracy + preference + .22f));
      int index = 0;
      while (index + 1 < count && options[index + 1] <= target) ++index;
      return options[index];
    }
    auto pressure = [&](int i) {
      int need = board.bids[i] - board.taken[i];
      if (need <= 0 || need > board.left) return 0.0f;
      const float base = 1.0f + std::min(1.4f, bidValue(board.bids[i]) / 12.0f);
      if (!scorePlay) return base;
      const float urgency = 1 + .3f * float(need) / board.left;
      const float value = std::min(3.3f, (.35f * base + .65f * board.importance[i]) * urgency);
      return partnership ? value * board.roles[i] : value;
    };
    float own = pressure(seat), friendNeed = pressure(companion);
    const auto signals = partnership && phase == 2 ? publicSignals(board, seat) : Signals{};
    int best = options[0];
    float top = -1e10f;
    for (int i = 0; i < count; ++i) {
      int card = options[i];
      float value;
      if (phase == 0) value = handStrength(hand, card - 52);
      else {
        int color = suit(card), height = rank(card), mask = bit(card);
        bool high = !(board.remaining[color] & ~hand[color] & ~((mask << 1) - 1));
        value = -.6f * (height + (color == board.trump ? 12 : 0)) - (high ? 6 : 0);
        if (!board.played) {
          bool trumpOutside = (board.remaining[board.trump] & ~hand[board.trump]) != 0;
          bool enemyVoid = ((board.voids[next(seat)] | board.voids[(seat + 3) & 3]) & (1 << color)) != 0;
          bool friendVoid = (board.voids[companion] & (1 << color)) != 0;
          bool cut = color != board.trump && trumpOutside && enemyVoid;
          value += (height + (high ? 13 : 0) - (cut ? 16 : 0)) * std::min(1.7f, own);
          if (friendNeed && color != board.trump) value += (friendVoid && trumpOutside && !enemyVoid ? 13 : 4) * friendNeed / (1 + own);
          if (partnership) value += board.roles[companion] * (.60f * signals.leads[color] - .24f * signals.discards[color]);
        } else if (suit(board.top) == color ? card > board.top : color == board.trump) {
          float deny = pressure(board.winner);
          if (scorePlay && board.winner != companion && board.bids[board.winner] - board.taken[board.winner] == 1) deny *= 1.5f;
          float gain = board.winner == companion ? (own - friendNeed) * 12 - 9 : 9 + own * 14 + deny * 7;
          if (partnership && board.winner != companion && color == board.lead && (board.played == 3 || high)) {
            int missed = 0;
            for (int previous : signals.missed) if (previous >= 0 && suit(previous) == color && previous < card) ++missed;
            gain += 1.5f + std::min(2, missed) * 2.5f;
          }
          value += gain * (board.played == 3 || high ? 1 : .63f);
        } else if (partnership && board.winner == companion && color != board.lead && color != board.trump
                   && hand[color] < (1 << 7)) {
          value += .6f;
        }
      }
      if (value > top) {top = value; best = card;}
    }
    return best;
  }

  int decide(const Hand &own, const int *options, int count, int seat, int phase) {
    if (count == 1 && !trace) return options[0];
    int countSeen = ++observations[phase];
    const int samples = scorePlay ? (phase == 2 ? int(examples.size()) : 0) : SamplesPerPhase;
    const int slot = countSeen <= samples ? countSeen - 1 : decisions.below(countSeen);
    const bool sample = slot < samples;
    const bool explore = decisions.below(100) < (sample ? 38 : 4);
    int action = -1;
    Features input{};
    if (sample || trace) input = encode(board, own, seat, phase, partnership);
    if (sample && !network.weights.empty() && decisions.below(100) < 53) {
      action = network.choose(input, options, count);
      ++neuralTurns;
    } else if (explore) {
      int choices = count;
      if (phase == 1) choices = std::min(choices, std::max(2, int(std::ceil(handStrength(own, board.trump) + 2)) - (options[0] - 55) + 1));
      action = options[decisions.below(choices)];
    } else action = heuristic(own, options, count, seat, phase);
    if (sample) {
      Example &entry = examples[(scorePlay ? 0 : phase * SamplesPerPhase) + slot];
      std::copy_n(input.begin(), network.features, entry.row.begin());
      entry.row[network.features] = int8_t(action);
      entry.row[network.features + 2] = -1;
      entry.seat = seat;
      entry.round = board.round;
    }
    if (trace) {
      std::cout << "A " << seat << ' ' << phase << ' ' << action;
      for (int i = 0; i < network.features; ++i) std::cout << ' ' << int(input[i]);
      std::cout << '\n';
    }
    return action;
  }

  void deal() {
    std::array<int, 52> deck;
    for (int i = 0; i < 52; ++i) deck[i] = i;
    for (int i = 51; i; --i) std::swap(deck[i], deck[cards.below(i + 1)]);
    hands = {};
    for (int i = 0; i < 52; ++i) hands[i / 13][suit(deck[i])] |= bit(deck[i]);
    if (trace) {
      std::cout << "D " << board.dealer;
      for (int card : deck) std::cout << ' ' << card;
      std::cout << '\n';
    }
  }

public:
  int neuralTurns = 0, rounds = 0;
  Match(uint64_t seed, const Network &model, bool log, bool scorePolicy, bool partnershipPolicy)
    : cards{seed}, decisions{seed ^ 0x904f2b3a2652e31bULL}, network(model), trace(log),
      scorePlay(scorePolicy), partnership(partnershipPolicy) {}

  int play(std::ostream &dataset) {
    int dealer = cards.below(4);
    while (board.round < 300) {
      board.reset(dealer);
      deal();
      int seat = next(dealer), options[52];
      for (int i = 0; i < 4; ++i) options[i] = 52 + i;
      board.trump = decide(hands[seat], options, 4, seat, 0) - 52;
      int committed = 0;
      for (int i = 0; i < 4; ++i) {
        int count = legalBids(seat, options, committed);
        board.bids[seat] = decide(hands[seat], options, count, seat, 1) - 55;
        committed += bidValue(board.bids[seat]);
        seat = next(seat);
      }
      dealer = next(dealer);
      if (committed < 11) continue;
      if (scorePlay) board.weighContracts();
      if (partnership) board.assignRoles();
      for (int turn = 0; turn < 52; ++turn) {
        Hand &own = hands[seat];
        int count = 0;
        bool follows = board.played && own[board.lead];
        for (int color = 0; color < 4; ++color) {
          if (follows && color != board.lead) continue;
          unsigned mask = own[color];
          while (mask) {
            options[count++] = color * 13 + std::countr_zero(mask);
            mask &= mask - 1;
          }
        }
        int card = decide(own, options, count, seat, 2);
        own[suit(card)] &= ~bit(card);
        seat = board.apply(seat, card, partnership);
      }
      ++rounds;
      for (int i = 0; i < 4; ++i) board.scores[i] += bidValue(board.bids[i]) * (board.taken[i] >= board.bids[i] ? 1 : -1);
      for (auto &entry : examples) if (entry.round == board.round) {
        int a = entry.seat, b = partner(a);
        if (scorePlay) {
          const int c = next(a), d = partner(c);
          entry.row[network.features + 2] = int8_t(int(board.taken[a] >= board.bids[a]) + int(board.taken[b] >= board.bids[b])
            + int(board.taken[c] < board.bids[c]) + int(board.taken[d] < board.bids[d]));
        } else entry.row[network.features + 2] = int8_t(board.taken[a] >= board.bids[a] && board.taken[b] >= board.bids[b]);
      }
      int winner = matchWinner(board.scores);
      if (trace) {
        std::cout << "S " << winner;
        for (int value : board.scores) std::cout << ' ' << value;
        std::cout << '\n';
      }
      if (winner < 0) continue;
      for (auto &entry : examples) if (entry.round) {
        entry.row[network.features + 1] = int8_t((entry.seat & 1) == winner);
        dataset.write(reinterpret_cast<const char *>(entry.row.data()), network.features + 3);
      }
      return winner;
    }
    return -1;
  }
};

int main(int argc, char **argv) try {
  const std::string mode = argc > 1 ? argv[argc - 1] : "";
  const bool partnership = mode == "--partnership";
  const bool scorePlay = partnership || mode == "--score-play";
  const int features = partnership ? PartnershipFeatures : FeatureCount;
  if (scorePlay) --argc;
  if (argc == 3 && std::string(argv[1]) == "trace") {
    Network initial(nullptr, features);
    Match match(std::stoull(argv[2]), initial, true, scorePlay, partnership);
    std::ofstream sink;
    return match.play(sink) < 0;
  }
  if (argc < 5 || argc > 6) throw std::runtime_error("selfplay <games> <seed> <threads> <directory> [weights.bin] [--score-play|--partnership]");
  const int games = std::stoi(argv[1]), threads = std::stoi(argv[3]);
  const uint64_t seed = std::stoull(argv[2]);
  const std::filesystem::path folder(argv[4]);
  if (games < 1 || threads < 1) throw std::runtime_error("Positive games and thread counts required");
  std::filesystem::create_directories(folder);
  const Network model(argc == 6 ? argv[5] : nullptr, features);
  std::atomic<int> completed(0), discarded(0), rounds(0), neuralTurns(0);
  std::atomic<bool> failed(false);
  std::vector<std::thread> jobs;
  for (int t = 0; t < std::min(threads, games); ++t) jobs.emplace_back([&, t] {
    std::ofstream dataset(folder / (std::to_string(t) + ".samples"), std::ios::binary);
    for (int i = t; dataset && i < games; i += threads) {
      uint64_t episode = seed + uint64_t(i) * 0x9e3779b97f4a7c15ULL;
      for (;;) {
        Match match(episode, model, false, scorePlay, partnership);
        if (match.play(dataset) >= 0) {
          rounds += match.rounds;
          neuralTurns += match.neuralTurns;
          int done = ++completed;
          if (done % 20000 == 0) std::cout << "Completed " << done << '/' << games << " games in this stage" << std::endl;
          break;
        }
        ++discarded;
        episode += 0x7f4a7c15904851a7ULL;
      }
    }
    dataset.flush();
    if (!dataset) failed = true;
  });
  for (auto &job : jobs) job.join();
  if (failed || completed != games) throw std::runtime_error("The training data was not saved completely");
  std::cout << "{\"games\":" << completed << ",\"rounds\":" << rounds << ",\"discarded\":" << discarded
    << ",\"neuralTurns\":" << neuralTurns << "}" << std::endl;
} catch (const std::exception &error) {std::cerr << error.what() << '\n'; return 1;}
