/**
 * Build-battle themes. Looser than the daily prompts on purpose: the fun is in seeing how differently
 * friends read the same few words, and nothing has to be machine-guessable.
 */
export const BATTLE_THEMES: readonly string[] = [
  'haunted house', 'underwater city', 'dream breakfast', 'tiny wizard', 'space diner', 'cozy cabin',
  'secret villain lair', 'dragon nap', 'treehouse', 'robot best friend', 'winter market', 'pirate treasure',
  'fancy frog', 'moon base', 'monster under the bed', 'enchanted forest', 'sandwich of legend', 'rainy day',
  'castle in the sky', 'alien pet', 'birthday disaster', 'deep sea monster', 'wizard tower', 'desert oasis',
  'superhero landing', 'ghost party', 'lava world', 'bakery', 'jungle ruins', 'time machine',
  'snail race', 'cursed object', 'magic potion', 'city at night', 'campfire story', 'royal cat',
  'giant vegetable', 'train journey', 'lost sock', 'volcano vacation', 'mermaid cafe', 'knight in trouble',
  'mushroom village', 'rocket launch', 'circus', 'haunted vending machine', 'penguin office', 'island for one',
  'ancient temple', 'the worst haircut', 'cloud kingdom', 'video game boss', 'garden gnome uprising', 'soup',
  'yeti selfie', 'lighthouse', 'dinosaur at work', 'midnight snack', 'flying machine', 'beach day',
  'spooky pumpkin', 'crystal cave', 'duck with a job', 'your dream car', 'broken robot', 'sunset',
]

/** How many recent themes a room remembers so they do not come straight back. */
export const RECENT_THEMES = 20

export function pickTheme(rng: () => number, recent: readonly string[]): string {
  const fresh = BATTLE_THEMES.filter(theme => !recent.includes(theme))
  const pool = fresh.length > 0 ? fresh : BATTLE_THEMES
  return pool[Math.max(0, Math.min(pool.length - 1, Math.floor(rng() * pool.length)))]!
}
