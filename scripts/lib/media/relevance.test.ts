import { describe, it, expect } from 'vitest';
import { buildClippersMatcher } from './relevance';

const is = buildClippersMatcher(['Brook Lopez', 'Kris Dunn', 'Derrick Jones Jr.', 'Yanic Konan Niederhäuser', 'Bradley Beal']);

describe('buildClippersMatcher', () => {
  it('matches the team name and full roster names', () => {
    expect(is('Clippers at Nuggets, 7:30')).toBe(true);
    expect(is('Kris Dunn (ankle) is questionable')).toBe(true);
    expect(is('Derrick Jones scores 20')).toBe(true);
    expect(is('Yanic Konan Niederhauser debuts tonight')).toBe(true);
  });
  it('matches a distinctive last name alone, not a common one', () => {
    expect(is('Lopez is out with back soreness')).toBe(true);
    expect(is('Niederhäuser had 4 blocks')).toBe(true);
    expect(is('Dunn hits the game-winner')).toBe(false);
    expect(is('Jones and Brown lead Boston')).toBe(false);
    expect(is('Beal')).toBe(false);
  });
  it('matches possessives, punctuation and the #LAClippers hashtag', () => {
    const r = buildClippersMatcher(['James Harden', 'Ivica Zubac', 'Brook Lopez']);
    expect(r("Harden's step-back sinks Denver")).toBe(true);
    expect(r('Zubac’s double-double')).toBe(true);
    expect(r('Injury report: Lopez, questionable')).toBe(true);
    expect(r('Brook Lopez’s return')).toBe(true);
    expect(buildClippersMatcher([])('Big night #LAClippers')).toBe(true);
    expect(buildClippersMatcher([])('Follow @LAClippers for more')).toBe(true);
    expect(buildClippersMatcher([])("Hardens the defense")).toBe(false);
  });
  it('rejects other teams’ news and works with an empty roster', () => {
    expect(is("Dallas' Kyrie Irving sustained a fractured left thumb")).toBe(false);
    expect(buildClippersMatcher([])('Clippers sign a two-way guard')).toBe(true);
    expect(buildClippersMatcher([])('Brook Lopez traded')).toBe(false);
  });
});
