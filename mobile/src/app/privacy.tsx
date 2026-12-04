import React from "react";
import { Body, Card, Label, Screen } from "@/ui/components";

const POINTS: { title: string; text: string }[] = [
  { title: "No tracking", text: "This app has no analytics and no advertising. It does not read the phone's device identifiers, contacts or other apps." },
  {
    title: "Your position",
    text: "The app reads your position once, at the moment you send a report, photograph a site for checking, or ask for alerts near you. It is never read in the background. When you ask for alerts near you, the position stays on the phone: it only chooses the place and the forecast square.",
  },
  {
    title: "Photos and voice notes",
    text: "A photo is made smaller before it is sent, and the smaller copy carries no hidden position data. Photos and voice notes for a report wait inside the app only until the report is sent, and are deleted right after. Deleting an unsent report deletes its photo and voice note. Site-check photos and voice questions are deleted as soon as the server answers.",
  },
  {
    title: "What is sent with a report",
    text: "The kind of report, your note or voice note, the photo if you added one, your position and its accuracy, the time, your language, and a random code made when the app was first opened. The code lets the server limit repeated reports; it is not tied to your phone, your name or your number.",
  },
  {
    title: "Votes on a shared plan",
    text: "A vote is anonymous. The HELIOS site gives this phone a random code the first time it votes, so it can count one vote per phone and let you change it. The code is kept in the phone's secure storage and says nothing about you. Plans you opened are listed on this phone only.",
  },
  {
    title: "What stays on the phone",
    text: "Your settings, the last alerts you loaded (so they can be read without a connection), the planned changes you saved for site checks, and the server's reading of your last 20 sent reports. Sent reports keep no position on the phone. An alerts access key, if you typed one, is kept in the phone's secure storage.",
  },
  { title: "Web addresses", text: "Nothing personal is put in a web address. The place you chose and the area code are the only things the app puts in one." },
  { title: "Removing everything", text: "Settings has a button that deletes everything this app has saved on the phone, including unsent reports and their photos." },
];

export default function PrivacyScreen() {
  return (
    <Screen>
      {POINTS.map((p, i) => (
        <Card key={p.title}>
          <Label tone="signal">{`${String(i + 1).padStart(2, "0")} · ${p.title}`}</Label>
          <Body muted>{p.text}</Body>
        </Card>
      ))}
    </Screen>
  );
}
