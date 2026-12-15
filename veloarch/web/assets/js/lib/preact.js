/**
 * Preact + htm for the whole UI: every module imports from here, never from the vendor file directly.
 *
 * Exports
 *   html                       tagged template for JSX-like markup (htm bound to Preact's h)
 *   render, h, Fragment, Component
 *   createContext, useContext
 *   useState, useReducer, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useErrorBoundary
 *
 * Fragment: the standalone build does not export Preact's Fragment; any component that returns its children
 * behaves the same, so this one is used. Multiple root nodes in one html`` template also need no Fragment.
 */
import {
  h,
  html,
  render,
  Component,
  createContext,
  useContext,
  useState,
  useReducer,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
  useErrorBoundary,
} from "../../vendor/preact-htm-standalone.module.js";

export function Fragment(props) {
  return props.children;
}

export {
  h,
  html,
  render,
  Component,
  createContext,
  useContext,
  useState,
  useReducer,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
  useErrorBoundary,
};
