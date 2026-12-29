import { ContactSheet } from "@/components/ContactSheet";
import { GameIsland } from "@/components/game/GameIsland";

function Intro() {
  return (
    <div className="intro">
      <h1 className="display-xl">
        10 faces.
        <br />
        Some never existed.
      </h1>
      <p className="lede">
        10 portraits. 5 are real photos, 5 are AI. Answers revealed at the end.
      </p>
      <ul className="howto" aria-label="How to play">
        <li>
          <strong>Guess each portrait.</strong> Tap <span className="chip">📷 Real photo</span> or{" "}
          <span className="chip">🤖 AI</span>. On a keyboard, press R or A (or ← / →).
        </li>
        <li>
          <strong>No reveals until the end.</strong> You see every answer, your score and how everyone else did after
          your 10th guess.
        </li>
        <li>
          <strong>One try per day.</strong> Takes about a minute. A new set drops at 00:00 UTC.
        </li>
      </ul>
    </div>
  );
}

export default function Home() {
  return <GameIsland intro={<Intro />} aside={<ContactSheet />} />;
}
