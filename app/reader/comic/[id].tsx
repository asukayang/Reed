import { useLocalSearchParams } from 'expo-router';
import ReaderRoute from '../../../src/components/ReaderRoute';
export default function ComicRoute(){const{id}=useLocalSearchParams<{id:string}>();return <ReaderRoute key={id}/>;}
